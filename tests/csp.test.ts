import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildContentSecurityPolicy, injectCspMeta, parseHtmlDocument, serializeHtmlDocument, stripBaseTags } from "../src/csp.ts";
import "./dom.ts";

describe("content security policy", () => {
	it("blocks remote fetches and nested frames", () => {
		const policy = buildContentSecurityPolicy({ allowVaultAssets: false });
		assert.match(policy, /default-src 'none'/);
		assert.match(policy, /connect-src 'none'/);
		assert.match(policy, /frame-src 'none'/);
		assert.doesNotMatch(policy, /https:/);
		assert.doesNotMatch(policy, /blob:/);
	});

	it("allows blob assets only when vault assets are enabled", () => {
		const policy = buildContentSecurityPolicy({ allowVaultAssets: true });
		assert.match(policy, /img-src data: blob:/);
		assert.match(policy, /script-src 'unsafe-inline' blob:/);
	});

	it("injects CSP as the first head meta and strips <base>", () => {
		const html = `<!DOCTYPE html><html><head><base href="https://evil.example/"><title>x</title></head><body></body></html>`;
		const doc = parseHtmlDocument(html);
		stripBaseTags(doc);
		injectCspMeta(doc, buildContentSecurityPolicy({ allowVaultAssets: false }));
		assert.equal(doc.querySelectorAll("base").length, 0);
		const meta = doc.head.querySelector("meta");
		assert.equal(meta?.getAttribute("http-equiv"), "Content-Security-Policy");
		assert.match(serializeHtmlDocument(doc), /Content-Security-Policy/);
	});
});
