export function buildContentSecurityPolicy(options: { allowVaultAssets: boolean }): string {
	const blob = options.allowVaultAssets ? " blob:" : "";
	return [
		"default-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'none'",
		`script-src 'unsafe-inline'${blob}`,
		`style-src 'unsafe-inline'${blob}`,
		`img-src data:${blob}`,
		`font-src data:${blob}`,
		`media-src data:${blob}`,
		"connect-src 'none'",
		"frame-src 'none'",
		"object-src 'none'",
		"worker-src 'none'",
		"manifest-src 'none'",
	].join("; ");
}

export function injectCspMeta(doc: Document, policy: string): void {
	const head = doc.head ?? doc.documentElement.appendChild(doc.createElement("head"));
	const existing = Array.from(head.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]'));
	for (const node of existing) node.remove();

	const meta = doc.createElement("meta");
	meta.setAttribute("http-equiv", "Content-Security-Policy");
	meta.setAttribute("content", policy);
	head.insertBefore(meta, head.firstChild);
}

export function stripBaseTags(doc: Document): void {
	for (const base of Array.from(doc.querySelectorAll("base"))) {
		base.remove();
	}
}

export function serializeHtmlDocument(doc: Document): string {
	const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>";
	return `${doctype}\n${doc.documentElement.outerHTML}`;
}

export function parseHtmlDocument(html: string): Document {
	return new DOMParser().parseFromString(html, "text/html");
}
