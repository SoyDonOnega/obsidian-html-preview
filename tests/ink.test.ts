import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	emptyInkDocument,
	parseInkDocument,
	serializeInkDocument,
	sidecarPathFor,
	type StrokeItem,
	type TextItem,
} from "../src/ink/model.ts";
import {
	eraseFromStroke,
	itemInLasso,
	pointInPolygon,
	scaleItem,
	strokeHit,
	strokeOutlinePath,
	translateItem,
	unionBounds,
} from "../src/ink/geometry.ts";
import { recognizeShape } from "../src/ink/shapes.ts";
import { InkHistory } from "../src/ink/history.ts";
import { BRIDGE_SCRIPT_ID, BRIDGE_TAG, parseBridgeMessage } from "../src/ink/bridge.ts";
import { preparePreviewHtml, type AssetLoader, type BlobStore } from "../src/rewrite.ts";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/constants.ts";
import "./dom.ts";

function stroke(points: number[], extra: Partial<StrokeItem> = {}): StrokeItem {
	return { type: "stroke", id: "s1", tool: "pen", color: "#000000", width: 2, points, ...extra };
}

/** Freehand-ish samples along straight segments between corners. */
function trace(corners: [number, number][], perEdge = 20, jitter = 0): number[] {
	const out: number[] = [];
	for (let i = 0; i < corners.length - 1; i++) {
		const [ax, ay] = corners[i]!;
		const [bx, by] = corners[i + 1]!;
		for (let s = 0; s < perEdge; s++) {
			const t = s / perEdge;
			const wobble = jitter ? Math.sin((i * perEdge + s) * 1.7) * jitter : 0;
			out.push(ax + (bx - ax) * t + wobble, ay + (by - ay) * t - wobble, 0.5);
		}
	}
	const last = corners[corners.length - 1]!;
	out.push(last[0], last[1], 0.5);
	return out;
}

describe("ink document", () => {
	it("names the sidecar after the HTML file", () => {
		assert.equal(sidecarPathFor("notes/page.html"), "notes/page.html.annotations.json");
	});

	it("round-trips strokes and text", () => {
		const doc = emptyInkDocument();
		doc.canvas.width = 900;
		doc.items.push(stroke([1.234, 2, 0.5, 10, 20, 1], { closed: true }));
		const text: TextItem = { type: "text", id: "t1", x: 5, y: 6, text: "hola\nmundo", color: "#123abc", size: 18 };
		doc.items.push(text);
		const parsed = parseInkDocument(serializeInkDocument(doc));
		assert.ok(parsed);
		assert.equal(parsed.canvas.width, 900);
		assert.equal(parsed.items.length, 2);
		assert.deepEqual((parsed.items[0] as StrokeItem).points, [1.23, 2, 0.5, 10, 20, 1]);
		assert.equal((parsed.items[0] as StrokeItem).closed, true);
		assert.deepEqual(parsed.items[1], text);
	});

	it("rejects foreign files and drops malformed items", () => {
		assert.equal(parseInkDocument("not json"), null);
		assert.equal(parseInkDocument(JSON.stringify({ format: "other", version: 1 })), null);
		const parsed = parseInkDocument(
			JSON.stringify({
				format: "html-preview-ink",
				version: 1,
				canvas: { width: "wide" },
				items: [
					{ type: "stroke", id: "a", tool: "pen", color: "red", width: 2, points: [0, 0, 0.5] },
					{ type: "stroke", id: "b", tool: "laser", color: "#000000", width: 2, points: [0, 0, 0.5] },
					{ type: "stroke", id: "c", tool: "pen", color: "#000000", width: 2, points: [0, "x", 0.5] },
					{ type: "text", id: "d", x: 0, y: 0, text: "<img onerror=alert(1)>", color: "#000000", size: 999 },
					{ type: "stroke", id: "d", tool: "highlighter", color: "#FFFF00", width: 900, points: [0, 0, 7] },
				],
			}),
		);
		assert.ok(parsed);
		assert.equal(parsed.canvas.width, null);
		assert.equal(parsed.items.length, 2);
		const [text, hl] = parsed.items as [TextItem, StrokeItem];
		assert.equal(text.size, 200);
		assert.equal(hl.width, 200);
		assert.equal(hl.color, "#ffff00");
		assert.equal(hl.points[2], 1);
		assert.notEqual(hl.id, text.id, "duplicate ids are replaced");
	});
});

describe("ink geometry", () => {
	it("builds a closed outline for pen strokes and a circle for dots", () => {
		const path = strokeOutlinePath([0, 0, 0.5, 10, 0, 0.5, 20, 0, 1], 4);
		assert.match(path, /^M/);
		assert.match(path, /Z$/);
		assert.equal((path.match(/A/g) ?? []).length, 2, "two round caps");
		assert.match(strokeOutlinePath([5, 5, 0.5], 4), /^M3,5a2,2/);
	});

	it("hit-tests strokes with the stroke width", () => {
		const s = stroke([0, 0, 0.5, 100, 0, 0.5], { width: 4 });
		assert.equal(strokeHit(s, 50, 5, 3), true);
		assert.equal(strokeHit(s, 50, 10, 3), false);
	});

	it("splits a stroke under the precision eraser", () => {
		const s = stroke([0, 0, 0.5, 100, 0, 0.5], { width: 2 });
		let n = 0;
		const parts = eraseFromStroke(s, 50, 0, 5, () => `p${++n}`);
		assert.ok(parts);
		assert.equal(parts.length, 2);
		assert.ok(parts.every((p) => p.color === s.color && p.id.startsWith("p")));
		const maxLeft = Math.max(...parts[0]!.points.filter((_, i) => i % 3 === 0));
		const minRight = Math.min(...parts[1]!.points.filter((_, i) => i % 3 === 0));
		assert.ok(maxLeft < 45 && minRight > 55);
		assert.equal(eraseFromStroke(s, 50, 40, 5, () => "x"), null);
	});

	it("opens a closed shape instead of splitting it in two", () => {
		const square = stroke([0, 0, 0.5, 100, 0, 0.5, 100, 100, 0.5, 0, 100, 0.5], { closed: true });
		const parts = eraseFromStroke(square, 50, 0, 5, () => "cut");
		assert.ok(parts);
		assert.equal(parts.length, 1);
		assert.equal(parts[0]!.closed, undefined);
		const pts = parts[0]!.points;
		assert.ok(pts[0]! > 50 && pts[1] === 0, "starts just right of the cut");
		assert.ok(pts[pts.length - 3]! < 50 && pts[pts.length - 2] === 0, "ends just left of the cut");
	});

	it("selects items mostly inside a lasso", () => {
		const square = [0, 0, 100, 0, 100, 100, 0, 100];
		assert.equal(pointInPolygon(50, 50, square), true);
		assert.equal(pointInPolygon(150, 50, square), false);
		assert.equal(itemInLasso(stroke([10, 10, 0.5, 90, 90, 0.5]), square), true);
		assert.equal(itemInLasso(stroke([10, 10, 0.5, 190, 190, 0.5, 290, 290, 0.5]), square), false);
	});

	it("moves and scales items without mutating them", () => {
		const s = stroke([0, 0, 0.5, 10, 10, 0.5], { width: 2 });
		const moved = translateItem(s, 5, -5);
		assert.deepEqual(moved.points, [5, -5, 0.5, 15, 5, 0.5]);
		assert.deepEqual(s.points, [0, 0, 0.5, 10, 10, 0.5]);
		const scaled = scaleItem(s, 0, 0, 2);
		assert.deepEqual(scaled.points, [0, 0, 0.5, 20, 20, 0.5]);
		assert.equal(scaled.width, 4);
		const b = unionBounds([s, moved]);
		assert.deepEqual(b, { minX: -1, minY: -6, maxX: 16, maxY: 11 });
	});
});

describe("shape recognition", () => {
	it("snaps a nearly straight stroke to an axis-aligned line", () => {
		const shape = recognizeShape(trace([[0, 0], [200, 6]], 30, 0.5));
		assert.equal(shape?.kind, "line");
		assert.deepEqual(shape?.points, [0, 0, 0.5, 200, 0, 0.5]);
	});

	it("recognizes rectangles, triangles and ellipses", () => {
		const rect = recognizeShape(trace([[0, 0], [200, 2], [198, 120], [2, 118], [3, 4]], 25, 1));
		assert.equal(rect?.kind, "rectangle");
		assert.equal(rect?.closed, true);
		assert.equal((rect?.points.length ?? 0) / 3, 4);

		const tri = recognizeShape(trace([[0, 100], [60, 0], [120, 100], [2, 98]], 25, 1));
		assert.equal(tri?.kind, "triangle");

		const circle: number[] = [];
		for (let i = 0; i <= 60; i++) {
			const t = (i / 60) * Math.PI * 2;
			const r = 80 + Math.sin(i * 1.3) * 2;
			circle.push(100 + Math.cos(t) * r, 100 + Math.sin(t) * r, 0.5);
		}
		assert.equal(recognizeShape(circle)?.kind, "ellipse");
	});

	it("leaves scribbles alone", () => {
		const scribble: number[] = [];
		for (let i = 0; i < 80; i++) scribble.push(i * 3, (i % 2) * 40, 0.5);
		assert.equal(recognizeShape(scribble), null);
		assert.equal(recognizeShape([0, 0, 0.5, 2, 2, 0.5]), null);
	});
});

describe("ink history", () => {
	it("undoes and redoes snapshots", () => {
		const h = new InkHistory(2);
		const a = stroke([0, 0, 0.5], { id: "a" });
		const b = stroke([1, 1, 0.5], { id: "b" });
		h.push([]);
		h.push([a]);
		assert.deepEqual(h.undo([a, b]), [a]);
		assert.deepEqual(h.redo([a]), [a, b]);
		h.push([a, b]);
		assert.equal(h.canRedo, false);
		h.undo([]);
		h.undo([]);
		assert.equal(h.undo([]), null, "limited to two snapshots");
	});
});

describe("scroll bridge", () => {
	const loader: AssetLoader = { read: async () => null };
	const blobs: BlobStore = { create: () => "blob:x", revokeAll: () => undefined };

	it("is injected right after the CSP meta when requested", async () => {
		const html = `<!DOCTYPE html><html><head><script>window.page = 1</script></head><body></body></html>`;
		const out = await preparePreviewHtml(html, "a.html", { allowVaultAssets: false, loader, blobs, inkBridge: true });
		const doc = new DOMParser().parseFromString(out, "text/html");
		const head = Array.from(doc.head.children).map((el) => el.id || el.tagName.toLowerCase());
		assert.deepEqual(head, ["meta", BRIDGE_SCRIPT_ID, "script"]);
		const plain = await preparePreviewHtml(html, "a.html", { allowVaultAssets: false, loader, blobs });
		assert.equal(plain.includes(BRIDGE_SCRIPT_ID), false);
	});

	it("accepts only well-formed numeric scroll messages", () => {
		assert.deepEqual(parseBridgeMessage({ [BRIDGE_TAG]: 1, type: "scroll", x: 1, y: 2, width: 3, height: 4 }), {
			x: 1,
			y: 2,
			width: 3,
			height: 4,
		});
		assert.equal(parseBridgeMessage({ [BRIDGE_TAG]: 1, type: "scroll", x: "1", y: 2, width: 3, height: 4 }), null);
		assert.equal(parseBridgeMessage({ [BRIDGE_TAG]: 1, type: "scroll", x: NaN, y: 2, width: 3, height: 4 }), null);
		assert.equal(parseBridgeMessage({ type: "scroll", x: 1, y: 2, width: 3, height: 4 }), null);
		assert.equal(parseBridgeMessage("scroll"), null);
	});
});

describe("settings", () => {
	it("deep-merges ink presets and ignores bad values", () => {
		const merged = mergeSettings({
			allowScripts: false,
			ink: { tool: "lasso", eraserMode: "nuke", tools: { pen: { colors: ["#ABCDEF", "nope"], width: 9 } } },
		});
		assert.equal(merged.allowScripts, false);
		assert.equal(merged.ink.tool, "lasso");
		assert.equal(merged.ink.eraserMode, "stroke");
		assert.deepEqual(merged.ink.tools.pen.colors, ["#abcdef", ...DEFAULT_SETTINGS.ink.tools.pen.colors.slice(1)]);
		assert.equal(merged.ink.tools.pen.width, DEFAULT_SETTINGS.ink.tools.pen.width);
		assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS);
	});
});
