import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRewritableResourceUrl, normalizeVaultPath, resolveVaultRelativePath, splitSrcset } from "../src/urls.ts";

describe("resource URLs", () => {
	it("rejects remote and dangerous schemes", () => {
		assert.equal(isRewritableResourceUrl("https://example.com/x.png"), false);
		assert.equal(isRewritableResourceUrl("http://example.com/x.png"), false);
		assert.equal(isRewritableResourceUrl("//cdn.example/x.png"), false);
		assert.equal(isRewritableResourceUrl("javascript:alert(1)"), false);
		assert.equal(isRewritableResourceUrl("data:text/html,hi"), false);
		assert.equal(isRewritableResourceUrl("blob:abc"), false);
		assert.equal(isRewritableResourceUrl("#section"), false);
		assert.equal(isRewritableResourceUrl("mailto:a@b.c"), false);
	});

	it("accepts vault-relative paths", () => {
		assert.equal(isRewritableResourceUrl("style.css"), true);
		assert.equal(isRewritableResourceUrl("./img/a.png"), true);
		assert.equal(isRewritableResourceUrl("../shared/logo.svg"), true);
		assert.equal(isRewritableResourceUrl("/assets/app.css"), true);
	});

	it("resolves relative to the HTML file and blocks vault escape", () => {
		assert.equal(resolveVaultRelativePath("notes/page.html", "img/a.png"), "notes/img/a.png");
		assert.equal(resolveVaultRelativePath("notes/page.html", "./img/a.png"), "notes/img/a.png");
		assert.equal(resolveVaultRelativePath("notes/page.html", "../assets/a.css"), "assets/a.css");
		assert.equal(resolveVaultRelativePath("notes/page.html", "/assets/a.css"), "assets/a.css");
		assert.equal(resolveVaultRelativePath("notes/page.html", "../../etc/passwd"), null);
		assert.equal(resolveVaultRelativePath("page.html", "https://evil.example/x"), null);
	});

	it("normalizes dot segments", () => {
		assert.equal(normalizeVaultPath("a/./b/../c.png"), "a/c.png");
		assert.equal(normalizeVaultPath("../secret"), null);
	});

	it("splits srcset candidates", () => {
		const parts = splitSrcset("a.png 1x, b.png 2x");
		assert.equal(parts.length, 2);
		assert.equal(parts[0]?.url, "a.png");
		assert.equal(parts[1]?.descriptor, "2x");
	});
});
