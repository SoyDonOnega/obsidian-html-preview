import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectCssUrls, preparePreviewHtml, rewriteCssUrls, type AssetLoader, type BlobStore } from "../src/rewrite.ts";
import "./dom.ts";

class FakeBlobs implements BlobStore {
	readonly created: { mime: string; bytes: number }[] = [];
	private n = 0;

	create(data: ArrayBuffer, mime: string): string {
		this.created.push({ mime, bytes: data.byteLength });
		this.n += 1;
		return `blob:test/${this.n}`;
	}

	revokeAll(): void {}
}

function memoryLoader(files: Record<string, string>): AssetLoader {
	return {
		async read(path: string): Promise<ArrayBuffer | null> {
			const text = files[path];
			if (text === undefined) return null;
			return new TextEncoder().encode(text).buffer;
		},
	};
}

describe("vault asset rewrite", () => {
	it("collects and rewrites CSS url() values", () => {
		const css = `body { background: url("./bg.png"); } .x { background: url('https://x/y.png'); }`;
		assert.deepEqual(collectCssUrls(css), ["./bg.png", "https://x/y.png"]);
		const rewritten = rewriteCssUrls(css, new Map([["./bg.png", "blob:test/1"]]));
		assert.match(rewritten, /blob:test\/1/);
		assert.match(rewritten, /https:\/\/x\/y\.png/);
	});

	it("rewrites relative img and stylesheet hrefs to blob URLs", async () => {
		const blobs = new FakeBlobs();
		const html = `<!DOCTYPE html><html><head><link rel="stylesheet" href="theme.css"></head><body><img src="./pic.png"></body></html>`;
		const out = await preparePreviewHtml(html, "docs/index.html", {
			allowVaultAssets: true,
			loader: memoryLoader({
				"docs/theme.css": "h1{color:red}",
				"docs/pic.png": "png-bytes",
			}),
			blobs,
		});
		assert.match(out, /blob:test\/1/);
		assert.match(out, /blob:test\/2/);
		assert.doesNotMatch(out, /href="theme\.css"/);
		assert.equal(blobs.created.length, 2);
	});

	it("does not rewrite remote URLs even when vault assets are on", async () => {
		const html = `<!DOCTYPE html><html><body><img src="https://evil.example/track.png"><script src="https://evil.example/x.js"></script></body></html>`;
		const out = await preparePreviewHtml(html, "index.html", {
			allowVaultAssets: true,
			loader: memoryLoader({}),
			blobs: new FakeBlobs(),
		});
		assert.match(out, /https:\/\/evil\.example\/track\.png/);
		assert.match(out, /https:\/\/evil\.example\/x\.js/);
		assert.match(out, /Content-Security-Policy/);
		assert.match(out, /connect-src 'none'/);
	});

	it("skips rewrite when vault assets are disabled", async () => {
		const html = `<!DOCTYPE html><html><body><img src="pic.png"></body></html>`;
		const out = await preparePreviewHtml(html, "index.html", {
			allowVaultAssets: false,
			loader: memoryLoader({ "pic.png": "x" }),
			blobs: new FakeBlobs(),
		});
		assert.match(out, /src="pic\.png"/);
		assert.doesNotMatch(out, /blob:/);
	});
});
