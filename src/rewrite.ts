import { injectBridgeScript } from "./ink/bridge";
import { MAX_ASSET_BYTES } from "./constants";
import { isTextCss, mimeFromPath } from "./mime";
import {
	injectCspMeta,
	parseHtmlDocument,
	serializeHtmlDocument,
	stripBaseTags,
	buildContentSecurityPolicy,
} from "./csp";
import {
	isRewritableResourceUrl,
	joinSrcset,
	resolveVaultRelativePath,
	splitSrcset,
} from "./urls";

export interface AssetLoader {
	read(path: string): Promise<ArrayBuffer | null>;
}

export interface BlobStore {
	create(data: ArrayBuffer, mime: string): string;
	revokeAll(): void;
}

const CSS_URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

const SRC_SELECTORS = [
	"img[src]",
	"source[src]",
	"video[src]",
	"audio[src]",
	"script[src]",
	"embed[src]",
	"input[src]",
	"track[src]",
].join(", ");

export function collectCssUrls(css: string): string[] {
	const urls: string[] = [];
	css.replace(CSS_URL_PATTERN, (_full, _quote: string, raw: string) => {
		urls.push(raw.trim());
		return _full;
	});
	return urls;
}

export function rewriteCssUrls(css: string, mapped: Map<string, string>): string {
	return css.replace(CSS_URL_PATTERN, (full, quote: string, raw: string) => {
		const next = mapped.get(raw.trim());
		if (!next) return full;
		const q = quote || '"';
		return `url(${q}${next}${q})`;
	});
}

export async function preparePreviewHtml(
	html: string,
	htmlPath: string,
	options: {
		allowVaultAssets: boolean;
		loader: AssetLoader;
		blobs: BlobStore;
		/** Inject the ink layer's scroll bridge. Only meaningful when the frame may run scripts. */
		inkBridge?: boolean;
	},
): Promise<string> {
	const doc = parseHtmlDocument(html);
	stripBaseTags(doc);
	injectCspMeta(doc, buildContentSecurityPolicy({ allowVaultAssets: options.allowVaultAssets }));
	if (options.inkBridge) injectBridgeScript(doc);

	if (options.allowVaultAssets) {
		const cache = new Map<string, string | null>();
		await rewriteDocumentAssets(doc, htmlPath, options.loader, options.blobs, cache);
	}

	return serializeHtmlDocument(doc);
}

async function rewriteDocumentAssets(
	doc: Document,
	htmlPath: string,
	loader: AssetLoader,
	blobs: BlobStore,
	cache: Map<string, string | null>,
): Promise<void> {
	const resolve = (url: string) => resolveAssetUrl(url, htmlPath, loader, blobs, cache);

	for (const el of Array.from(doc.querySelectorAll(SRC_SELECTORS))) {
		const src = el.getAttribute("src");
		if (!src) continue;
		const next = await resolve(src);
		if (next) el.setAttribute("src", next);
	}

	for (const el of Array.from(doc.querySelectorAll("video[poster]"))) {
		const poster = el.getAttribute("poster");
		if (!poster) continue;
		const next = await resolve(poster);
		if (next) el.setAttribute("poster", next);
	}

	for (const el of Array.from(doc.querySelectorAll("object[data]"))) {
		const data = el.getAttribute("data");
		if (!data) continue;
		const next = await resolve(data);
		if (next) el.setAttribute("data", next);
	}

	for (const el of Array.from(doc.querySelectorAll("link[href]"))) {
		const href = el.getAttribute("href");
		if (!href) continue;
		const next = await resolve(href);
		if (next) el.setAttribute("href", next);
	}

	for (const el of Array.from(doc.querySelectorAll("image[href], use[href]"))) {
		const href = el.getAttribute("href");
		if (!href) continue;
		const next = await resolve(href);
		if (next) el.setAttribute("href", next);
	}

	for (const el of Array.from(doc.querySelectorAll("img[srcset], source[srcset]"))) {
		const srcset = el.getAttribute("srcset");
		if (!srcset) continue;
		const parts = splitSrcset(srcset);
		let changed = false;
		for (const part of parts) {
			const next = await resolve(part.url);
			if (next) {
				part.url = next;
				changed = true;
			}
		}
		if (changed) el.setAttribute("srcset", joinSrcset(parts));
	}

	for (const el of Array.from(doc.querySelectorAll("[style]"))) {
		const style = el.getAttribute("style");
		if (!style) continue;
		const rewritten = await rewriteCssAssetUrls(style, htmlPath, loader, blobs, cache);
		if (rewritten !== style) el.setAttribute("style", rewritten);
	}

	for (const el of Array.from(doc.querySelectorAll("style"))) {
		const css = el.textContent ?? "";
		const rewritten = await rewriteCssAssetUrls(css, htmlPath, loader, blobs, cache);
		if (rewritten !== css) el.textContent = rewritten;
	}
}

async function rewriteCssAssetUrls(
	css: string,
	fromPath: string,
	loader: AssetLoader,
	blobs: BlobStore,
	cache: Map<string, string | null>,
): Promise<string> {
	const found = collectCssUrls(css);
	const mapped = new Map<string, string>();
	for (const url of found) {
		const next = await resolveAssetUrl(url, fromPath, loader, blobs, cache);
		if (next) mapped.set(url, next);
	}
	if (mapped.size === 0) return css;
	return rewriteCssUrls(css, mapped);
}

async function resolveAssetUrl(
	url: string,
	fromPath: string,
	loader: AssetLoader,
	blobs: BlobStore,
	cache: Map<string, string | null>,
): Promise<string | null> {
	if (!isRewritableResourceUrl(url)) return null;
	const vaultPath = resolveVaultRelativePath(fromPath, url);
	if (!vaultPath) return null;

	if (cache.has(vaultPath)) return cache.get(vaultPath) ?? null;

	// Reserve the cache key to break cycles (css -> css).
	cache.set(vaultPath, null);

	const data = await loader.read(vaultPath);
	if (!data || data.byteLength === 0 || data.byteLength > MAX_ASSET_BYTES) {
		return null;
	}

	let payload = data;
	if (isTextCss(vaultPath)) {
		const text = new TextDecoder().decode(data);
		const rewritten = await rewriteCssAssetUrls(text, vaultPath, loader, blobs, cache);
		payload = new TextEncoder().encode(rewritten).buffer as ArrayBuffer;
	}

	const blobUrl = blobs.create(payload, mimeFromPath(vaultPath));
	cache.set(vaultPath, blobUrl);
	return blobUrl;
}
