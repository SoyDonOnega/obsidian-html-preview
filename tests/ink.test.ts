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
	boxHandles,
	editModeOf,
	eraseFromStroke,
	isEditableShape,
	moveVertex,
	resizeBounds,
	resizeStroke,
	scaleText,
	strokeHit,
	textBounds,
	strokeOutlinePath,
	translateItem,
	unionBounds,
} from "../src/ink/geometry.ts";
import { recognizeShape, straightenStroke } from "../src/ink/shapes.ts";
import { InkHistory } from "../src/ink/history.ts";
import {
	BRIDGE_SCRIPT,
	BRIDGE_SCRIPT_ID,
	BRIDGE_TAG,
	findMessage,
	MAX_FIND_LENGTH,
	parseBridgeMessage,
	parseFindResult,
	printMessage,
} from "../src/ink/bridge.ts";
import { preparePreviewHtml, type AssetLoader, type BlobStore } from "../src/rewrite.ts";
import { DEFAULT_SETTINGS, mergeSettings, NOTE_COLORS } from "../src/constants.ts";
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

	it("keeps sticky-note fills and pads the note around its text", () => {
		const note: TextItem = { type: "text", id: "n", x: 10, y: 20, text: "hola", color: "#1f1f1f", size: 20, fill: "#FEF08A" };
		const raw = JSON.stringify({ format: "html-preview-ink", version: 1, items: [note, { ...note, id: "m", fill: "yellow" }] });
		const [kept, dropped] = parseInkDocument(raw)!.items as TextItem[];
		assert.equal(kept!.fill, "#fef08a");
		assert.equal(dropped!.fill, undefined, "invalid fill falls back to plain text");
		const plain = textBounds({ ...note, fill: undefined });
		const padded = textBounds(note);
		assert.equal(plain.minX - padded.minX, 10, "half the font size of margin");
		assert.equal(padded.maxY - plain.maxY, 10);
	});

	it("keeps the shape kind of Shape-tool strokes and loads files without it", () => {
		const doc = emptyInkDocument();
		doc.items.push(stroke([0, 0, 0.5, 10, 0, 0.5, 10, 10, 0.5, 0, 10, 0.5], { id: "r", tool: "shape", closed: true, shape: "rectangle" }));
		doc.items.push(stroke([0, 0, 0.5, 10, 10, 0.5], { id: "old", tool: "shape" }));
		doc.items.push(stroke([0, 0, 0.5, 10, 10, 0.5], { id: "pen", shape: "line" }));
		const parsed = parseInkDocument(serializeInkDocument(doc));
		assert.ok(parsed);
		const [rect, old, pen] = parsed.items as StrokeItem[];
		assert.equal(rect!.shape, "rectangle");
		assert.equal(old!.shape, undefined);
		assert.equal(pen!.shape, undefined, "only Shape-tool strokes carry a kind");
		const bogus = parseInkDocument(
			JSON.stringify({ format: "html-preview-ink", version: 1, items: [{ type: "stroke", id: "x", tool: "shape", color: "#000000", width: 2, points: [0, 0, 0.5, 1, 1, 0.5], shape: "star" }] }),
		);
		assert.equal((bogus?.items[0] as StrokeItem).shape, undefined);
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
		const square = stroke([0, 0, 0.5, 100, 0, 0.5, 100, 100, 0.5, 0, 100, 0.5], { tool: "shape", closed: true, shape: "rectangle" });
		const parts = eraseFromStroke(square, 50, 0, 5, () => "cut");
		assert.ok(parts);
		assert.equal(parts.length, 1);
		assert.equal(parts[0]!.closed, undefined);
		assert.equal(parts[0]!.shape, undefined, "a cut shape is plain ink");
		const pts = parts[0]!.points;
		assert.ok(pts[0]! > 50 && pts[1] === 0, "starts just right of the cut");
		assert.ok(pts[pts.length - 3]! < 50 && pts[pts.length - 2] === 0, "ends just left of the cut");
	});

	it("moves items without mutating them", () => {
		const s = stroke([0, 0, 0.5, 10, 10, 0.5], { width: 2 });
		const moved = translateItem(s, 5, -5);
		assert.deepEqual(moved.points, [5, -5, 0.5, 15, 5, 0.5]);
		assert.deepEqual(s.points, [0, 0, 0.5, 10, 10, 0.5]);
		const b = unionBounds([s, moved]);
		assert.deepEqual(b, { minX: -1, minY: -6, maxX: 16, maxY: 11 });
	});
});

describe("shape and text editing", () => {
	const rect = stroke([0, 0, 0.5, 100, 0, 0.5, 100, 50, 0.5, 0, 50, 0.5], { tool: "shape", closed: true, shape: "rectangle" });

	it("edits rectangles and ellipses by their box, polygons and lines by their vertices", () => {
		assert.equal(editModeOf(rect), "box");
		assert.equal(editModeOf({ ...rect, shape: "ellipse" }), "box");
		assert.equal(editModeOf({ ...rect, shape: undefined }), "box", "older files without a kind");
		assert.equal(editModeOf({ ...rect, shape: "triangle" }), "vertices");
		assert.equal(editModeOf({ ...rect, shape: "line" }), "vertices");
		assert.equal(editModeOf({ type: "text", id: "t", x: 0, y: 0, text: "a", color: "#000000", size: 12 }), "text");
		assert.equal(isEditableShape(rect), true);
		assert.equal(isEditableShape(stroke([0, 0, 0.5])), false, "pen ink is not editable");
	});

	it("drags box handles with the opposite edges fixed", () => {
		const b = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
		assert.deepEqual(boxHandles(b)[4], [100, 50]);
		assert.deepEqual(resizeBounds(b, 4, 200, 80), { minX: 0, minY: 0, maxX: 200, maxY: 80 }, "se corner");
		assert.deepEqual(resizeBounds(b, 3, 150, 999), { minX: 0, minY: 0, maxX: 150, maxY: 50 }, "e side only moves x");
		assert.deepEqual(resizeBounds(b, 0, 500, 500, 2), { minX: 98, minY: 48, maxX: 100, maxY: 50 }, "never inverts");
	});

	it("resizes each axis on its own and keeps the shape and width", () => {
		const out = resizeStroke(rect, { minX: 0, minY: 0, maxX: 100, maxY: 50 }, { minX: 10, minY: 10, maxX: 210, maxY: 110 });
		assert.deepEqual(out.points, [10, 10, 0.5, 210, 10, 0.5, 210, 110, 0.5, 10, 110, 0.5]);
		assert.equal(out.width, rect.width);
		assert.equal(out.shape, "rectangle");
		assert.deepEqual(rect.points.slice(0, 3), [0, 0, 0.5], "input untouched");
		const flat = stroke([0, 5, 0.5, 100, 5, 0.5], { tool: "shape" });
		const moved = resizeStroke(flat, { minX: 0, minY: 5, maxX: 100, maxY: 5 }, { minX: 0, minY: 20, maxX: 50, maxY: 20 });
		assert.deepEqual(moved.points, [0, 20, 0.5, 50, 20, 0.5], "a flat axis only moves");
	});

	it("moves one vertex and scales text size", () => {
		const tri = stroke([0, 100, 0.5, 60, 0, 0.5, 120, 100, 0.5], { tool: "shape", closed: true, shape: "triangle" });
		assert.deepEqual(moveVertex(tri, 1, 60, -40).points, [0, 100, 0.5, 60, -40, 0.5, 120, 100, 0.5]);
		assert.equal(moveVertex(tri, 7, 0, 0), tri, "out-of-range index is a no-op");
		const text: TextItem = { type: "text", id: "t", x: 5, y: 5, text: "hola", color: "#000000", size: 18 };
		assert.deepEqual(scaleText(text, 2), { ...text, size: 36 });
		assert.equal(scaleText(text, 100).size, 200);
		assert.equal(scaleText(text, 0.01).size, 4);
	});

	it("erases only the part of a pen stroke the eraser touches", () => {
		const line = stroke([0, 0, 0.5, 300, 0, 0.5], { width: 2 });
		const parts = eraseFromStroke(line, 150, 0, 4, () => "p");
		assert.ok(parts);
		const xs = parts.flatMap((p) => p.points.filter((_, i) => i % 3 === 0));
		assert.equal(Math.min(...xs), 0);
		assert.equal(Math.max(...xs), 300);
		assert.ok(xs.every((x) => Math.abs(x - 150) > 4), "only the touched span is gone");
		assert.deepEqual(eraseFromStroke(stroke([5, 5, 0.5]), 5, 5, 3, () => "p"), [], "a dot under the eraser disappears");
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

	it("straightens nearly straight pen and highlighter strokes", () => {
		const wobbly = trace([[0, 0], [300, 8]], 40, 2);
		const line = straightenStroke(wobbly, 40);
		assert.ok(line);
		assert.equal(line.length, 6, "two points");
		assert.deepEqual([line[0], line[1], line[3], line[4]], [0, 0, 300, 0], "snapped horizontal");

		const pressured = [0, 0, 0.2, 100, 1, 0.4, 200, 0, 0.6];
		assert.ok(Math.abs(straightenStroke(pressured, 40)![2]! - 0.4) < 1e-9, "keeps the mean pressure");

		const diagonal = straightenStroke(trace([[0, 0], [200, 120]], 30, 1), 40);
		assert.deepEqual([diagonal![3], diagonal![4]], [200, 120], "off-axis lines keep their angle");
	});

	it("does not straighten handwriting, curves or back-and-forth passes", () => {
		assert.equal(straightenStroke(trace([[0, 0], [30, 1]], 10), 40), null, "short strokes");
		const arc: number[] = [];
		for (let i = 0; i <= 30; i++) arc.push(i * 10, Math.sin((i / 30) * Math.PI) * 40, 0.5);
		assert.equal(straightenStroke(arc, 40), null, "curves");
		assert.equal(straightenStroke(trace([[0, 0], [200, 0], [50, 2], [250, 0]], 20), 40), null, "back and forth");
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

	it("builds find and print requests and reads find results", () => {
		assert.deepEqual(findMessage("hola", true, true), { [BRIDGE_TAG]: 1, type: "find", query: "hola", backwards: true, restart: true });
		assert.equal((findMessage("x".repeat(9999)).query as string).length, MAX_FIND_LENGTH);
		assert.deepEqual(printMessage(), { [BRIDGE_TAG]: 1, type: "print" });
		assert.equal(parseFindResult({ [BRIDGE_TAG]: 1, type: "found", found: false }), false);
		assert.equal(parseFindResult({ [BRIDGE_TAG]: 1, type: "found", found: "yes" }), null);
		assert.equal(parseFindResult({ type: "found", found: true }), null);
	});

	it("runs find and print inside the page and answers only its parent", () => {
		const posted: unknown[] = [];
		const finds: unknown[][] = [];
		let printed = 0;
		let cleared = 0;
		let onMessage: ((e: { source: unknown; data: unknown }) => void) | null = null;
		const parent = { postMessage: (m: unknown) => posted.push(m) };
		const globals = {
			document: { documentElement: {}, scrollingElement: null },
			scrollX: 0,
			scrollY: 0,
			addEventListener: (type: string, fn: never) => {
				if (type === "message") onMessage = fn;
			},
			parent,
			find: (...args: unknown[]) => (finds.push(args), args[0] === "hola"),
			print: () => void printed++,
			getSelection: () => ({ removeAllRanges: () => void cleared++ }),
			requestAnimationFrame: () => 0,
			ResizeObserver: undefined,
			scrollBy: () => undefined,
		};
		new Function(...Object.keys(globals), BRIDGE_SCRIPT)(...Object.values(globals));
		assert.ok(onMessage);
		const send = (data: unknown, source: unknown = parent) => onMessage!({ source, data });

		send(findMessage("hola", false, true));
		assert.deepEqual(finds[0], ["hola", false, false, true]);
		assert.equal(cleared, 1, "a new query starts from the top");
		assert.deepEqual(posted.at(-1), { [BRIDGE_TAG]: 1, type: "found", found: true });
		send(findMessage("nada", true));
		assert.deepEqual(posted.at(-1), { [BRIDGE_TAG]: 1, type: "found", found: false });
		send(findMessage(""));
		assert.equal(cleared, 2, "an empty query clears the highlight");

		send(printMessage());
		assert.equal(printed, 1);
		send(printMessage(), { other: true });
		send({ type: "print" });
		assert.equal(printed, 1, "ignores other windows and untagged messages");
	});
});

describe("settings", () => {
	it("deep-merges ink presets and ignores bad values", () => {
		const merged = mergeSettings({
			allowScripts: false,
			ink: { tool: "lasso", drawAndHold: true, eraserMode: "partial", tools: { pen: { colors: ["#ABCDEF", "nope"], width: 9 } } },
		});
		assert.equal(merged.allowScripts, false);
		assert.equal(merged.ink.tool, "pen", "the removed lasso falls back to the pen");
		assert.equal("drawAndHold" in merged.ink, false, "removed options are dropped");
		assert.equal("eraserMode" in merged.ink, false);
		assert.deepEqual(merged.ink.tools.pen.colors, ["#abcdef", ...DEFAULT_SETTINGS.ink.tools.pen.colors.slice(1)]);
		assert.equal(merged.ink.tools.pen.width, DEFAULT_SETTINGS.ink.tools.pen.width);
		assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS);
	});

	it("replaces a saved three-color text palette with the four note colors", () => {
		const old = mergeSettings({ ink: { tools: { text: { colors: ["#1f1f1f", "#1d4ed8", "#dc2626"], color: 1, width: 2 } } } });
		assert.deepEqual(old.ink.tools.text.colors, NOTE_COLORS);
		assert.equal(old.ink.tools.text.color, 2, "yellow by default");
		assert.equal(old.ink.tools.text.width, 2, "the size choice is kept");
		const custom = ["#ffffff", ...NOTE_COLORS.slice(1)];
		const kept = mergeSettings({ ink: { tools: { text: { colors: custom, color: 0 } } } });
		assert.deepEqual(kept.ink.tools.text.colors, custom);
		assert.equal(kept.ink.tools.text.color, 0);
	});
});
