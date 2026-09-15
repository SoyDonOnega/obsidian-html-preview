/**
 * Classify and resolve resource URLs for vault HTML previews.
 * Remote schemes and javascript: are never treated as vault assets.
 */

export function stripUrlTail(url: string): { path: string; tail: string } {
	const hash = url.indexOf("#");
	const query = url.indexOf("?");
	let cut = url.length;
	if (hash >= 0) cut = Math.min(cut, hash);
	if (query >= 0) cut = Math.min(cut, query);
	return { path: url.slice(0, cut), tail: url.slice(cut) };
}

export function isRewritableResourceUrl(url: string): boolean {
	const trimmed = url.trim();
	if (!trimmed) return false;
	if (trimmed.startsWith("#")) return false;
	const lower = trimmed.toLowerCase();
	if (lower.startsWith("javascript:")) return false;
	if (lower.startsWith("vbscript:")) return false;
	if (lower.startsWith("data:")) return false;
	if (lower.startsWith("blob:")) return false;
	if (trimmed.startsWith("//")) return false;
	// Any other scheme (http, https, app, file, mailto, …) is not a vault-relative asset.
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
	return true;
}

export function normalizeVaultPath(path: string): string | null {
	const collapsed = path.replace(/\\/g, "/").replace(/\/+/g, "/");
	const parts: string[] = [];
	for (const segment of collapsed.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (parts.length === 0) return null;
			parts.pop();
			continue;
		}
		parts.push(segment);
	}
	return parts.join("/");
}

export function parentDir(path: string): string {
	const normalized = path.replace(/\\/g, "/");
	const idx = normalized.lastIndexOf("/");
	if (idx < 0) return "";
	return normalized.slice(0, idx);
}

/**
 * Resolve a relative URL against the HTML file's vault path.
 * Returns null if the result would escape the vault root.
 */
export function resolveVaultRelativePath(htmlFilePath: string, url: string): string | null {
	if (!isRewritableResourceUrl(url)) return null;
	const { path: rawPath } = stripUrlTail(url.trim());
	const decoded = safeDecode(rawPath);
	if (decoded === null) return null;

	const base = parentDir(htmlFilePath);
	const joined = decoded.startsWith("/")
		? decoded.slice(1)
		: base
			? `${base}/${decoded}`
			: decoded;
	return normalizeVaultPath(joined);
}

function safeDecode(path: string): string | null {
	try {
		return decodeURIComponent(path);
	} catch {
		return null;
	}
}

export function splitSrcset(srcset: string): { url: string; descriptor: string }[] {
	return srcset
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => {
			const match = part.match(/^(\S+)(?:\s+(.*))?$/);
			if (!match) return { url: part, descriptor: "" };
			return { url: match[1] ?? part, descriptor: match[2] ?? "" };
		});
}

export function joinSrcset(parts: { url: string; descriptor: string }[]): string {
	return parts
		.map((part) => (part.descriptor ? `${part.url} ${part.descriptor}` : part.url))
		.join(", ");
}
