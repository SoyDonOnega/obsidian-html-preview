import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { configureSandboxedIframe, sandboxAttribute, sandboxContainsSameOrigin, mountSandboxedHtml } from "../src/sandbox.ts";
import { HTML_EXTENSIONS, VIEW_TYPE_HTML_PREVIEW } from "../src/constants.ts";
import { createDocument } from "./dom.ts";

describe("sandboxed iframe", () => {
	it("never includes allow-same-origin", () => {
		assert.equal(sandboxContainsSameOrigin(sandboxAttribute(true)), false);
		assert.equal(sandboxContainsSameOrigin(sandboxAttribute(false)), false);
		assert.equal(sandboxAttribute(true), "allow-scripts");
		assert.equal(sandboxAttribute(false), "");
	});

	it("sets sandbox before src on a detached iframe", () => {
		const order: string[] = [];
		const doc = createDocument();
		const iframe = doc.createElement("iframe") as HTMLIFrameElement;
		const proto = Object.getPrototypeOf(iframe) as HTMLIFrameElement;
		const originalSet = iframe.setAttribute.bind(iframe);
		iframe.setAttribute = (name: string, value: string) => {
			order.push(`attr:${name}`);
			return originalSet(name, value);
		};
		const srcDesc = Object.getOwnPropertyDescriptor(proto, "src") ?? Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
		Object.defineProperty(iframe, "src", {
			configurable: true,
			set(value: string) {
				order.push("src");
				if (srcDesc?.set) srcDesc.set.call(iframe, value);
				else originalSet("src", value);
			},
			get() {
				return iframe.getAttribute("src") ?? "";
			},
		});

		configureSandboxedIframe(iframe, "blob:test/html", true);
		assert.ok(order.indexOf("attr:sandbox") < order.indexOf("src"));
		assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
		assert.equal(sandboxContainsSameOrigin(iframe.getAttribute("sandbox") ?? ""), false);
		assert.equal(iframe.getAttribute("referrerpolicy"), "no-referrer");
	});

	it("mounts a sandboxed iframe into the leaf container", () => {
		const doc = createDocument();
		const parent = doc.createElement("div") as HTMLElement;
		doc.body.appendChild(parent);
		const created: string[] = [];
		const mounted = mountSandboxedHtml(
			parent,
			"<!DOCTYPE html><html><body>hi</body></html>",
			true,
			(blob) => {
				created.push(blob.type);
				return "blob:test/preview";
			},
			() => undefined,
		);
		assert.equal(mounted.iframe.getAttribute("sandbox"), "allow-scripts");
		assert.equal(sandboxContainsSameOrigin(mounted.iframe.getAttribute("sandbox") ?? ""), false);
		assert.equal(mounted.iframe.getAttribute("src"), "blob:test/preview");
		assert.equal(created[0], "text/html");
		assert.equal(parent.querySelector("iframe"), mounted.iframe);
	});
});

describe("plugin contract", () => {
	it("registers html and htm on a dedicated view type", () => {
		assert.deepEqual([...HTML_EXTENSIONS], ["html", "htm"]);
		assert.equal(VIEW_TYPE_HTML_PREVIEW, "html-preview");
	});
});
