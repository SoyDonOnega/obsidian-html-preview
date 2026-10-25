/**
 * Annotation document stored next to an HTML file, modelled on GoodNotes:
 * the HTML is an immutable "background" and ink lives in a separate layer.
 *
 * Coordinates are CSS pixels in the previewed document (scroll-independent).
 * Stroke points are a flat array with stride 3: x, y, pressure (0..1).
 */

export const INK_FORMAT = "html-preview-ink";
export const INK_VERSION = 1;
export const INK_SIDECAR_SUFFIX = ".annotations.json";

export const MAX_ITEMS = 20000;
export const MAX_POINTS_PER_STROKE = 10000;
export const MAX_TEXT_LENGTH = 10000;
const MAX_COORD = 1_000_000;

export type StrokeTool = "pen" | "highlighter" | "shape";

export const SHAPE_KINDS = ["line", "triangle", "rectangle", "quad", "ellipse", "polygon"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export interface StrokeItem {
	type: "stroke";
	id: string;
	tool: StrokeTool;
	color: string;
	width: number;
	/** Flat x, y, pressure triples. */
	points: number[];
	/** Closed polyline (recognized rectangle, ellipse, …). */
	closed?: boolean;
	/** Recognized shape, kept so the shape stays editable as that shape. Absent on older files. */
	shape?: ShapeKind;
}

export interface TextItem {
	type: "text";
	id: string;
	x: number;
	y: number;
	text: string;
	color: string;
	size: number;
	/** Sticky-note background; absent on plain text from older files. */
	fill?: string;
}

export type InkItem = StrokeItem | TextItem;

export interface InkDocument {
	format: typeof INK_FORMAT;
	version: typeof INK_VERSION;
	/** Layout width the ink was drawn against; the preview is locked to it so ink stays aligned. */
	canvas: { width: number | null };
	items: InkItem[];
}

export function emptyInkDocument(): InkDocument {
	return { format: INK_FORMAT, version: INK_VERSION, canvas: { width: null }, items: [] };
}

export function sidecarPathFor(htmlPath: string): string {
	return `${htmlPath}${INK_SIDECAR_SUFFIX}`;
}

const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export function isColor(value: unknown): value is string {
	return typeof value === "string" && COLOR_PATTERN.test(value);
}

let idCounter = 0;

export function newItemId(): string {
	idCounter = (idCounter + 1) % 0x10000;
	return `${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function finite(value: unknown, min: number, max: number): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.min(max, Math.max(min, value));
}

function parseStroke(raw: Record<string, unknown>, id: string): StrokeItem | null {
	const tool = raw.tool;
	if (tool !== "pen" && tool !== "highlighter" && tool !== "shape") return null;
	if (!isColor(raw.color)) return null;
	const width = finite(raw.width, 0.1, 200);
	if (width === null) return null;
	if (!Array.isArray(raw.points)) return null;
	const flat = raw.points as unknown[];
	const count = Math.min(Math.floor(flat.length / 3), MAX_POINTS_PER_STROKE);
	if (count === 0) return null;
	const points: number[] = [];
	for (let i = 0; i < count; i++) {
		const x = finite(flat[i * 3], -MAX_COORD, MAX_COORD);
		const y = finite(flat[i * 3 + 1], -MAX_COORD, MAX_COORD);
		const p = finite(flat[i * 3 + 2], 0, 1);
		if (x === null || y === null || p === null) return null;
		points.push(x, y, p);
	}
	const stroke: StrokeItem = { type: "stroke", id, tool, color: raw.color.toLowerCase(), width, points };
	if (raw.closed === true) stroke.closed = true;
	if (tool === "shape" && (SHAPE_KINDS as readonly unknown[]).includes(raw.shape)) stroke.shape = raw.shape as ShapeKind;
	return stroke;
}

function parseText(raw: Record<string, unknown>, id: string): TextItem | null {
	if (typeof raw.text !== "string" || !raw.text) return null;
	if (!isColor(raw.color)) return null;
	const x = finite(raw.x, -MAX_COORD, MAX_COORD);
	const y = finite(raw.y, -MAX_COORD, MAX_COORD);
	const size = finite(raw.size, 4, 200);
	if (x === null || y === null || size === null) return null;
	const item: TextItem = { type: "text", id, x, y, text: raw.text.slice(0, MAX_TEXT_LENGTH), color: raw.color.toLowerCase(), size };
	if (isColor(raw.fill)) item.fill = raw.fill.toLowerCase();
	return item;
}

/**
 * Parse and sanitize a sidecar. Invalid items are dropped rather than failing
 * the whole file, so one corrupt stroke never loses the rest of the page.
 */
export function parseInkDocument(json: string): InkDocument | null {
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch {
		return null;
	}
	if (!data || typeof data !== "object") return null;
	const root = data as Record<string, unknown>;
	if (root.format !== INK_FORMAT || root.version !== INK_VERSION) return null;

	const doc = emptyInkDocument();
	const canvas = root.canvas as Record<string, unknown> | undefined;
	const width = finite(canvas?.width, 100, 20000);
	doc.canvas.width = width === null ? null : Math.round(width);

	const items = Array.isArray(root.items) ? root.items : [];
	const seen = new Set<string>();
	for (const entry of items.slice(0, MAX_ITEMS)) {
		if (!entry || typeof entry !== "object") continue;
		const raw = entry as Record<string, unknown>;
		let id = typeof raw.id === "string" && raw.id.length <= 64 ? raw.id : newItemId();
		if (seen.has(id)) id = newItemId();
		const item = raw.type === "stroke" ? parseStroke(raw, id) : raw.type === "text" ? parseText(raw, id) : null;
		if (!item) continue;
		seen.add(id);
		doc.items.push(item);
	}
	return doc;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function serializeInkDocument(doc: InkDocument): string {
	const items = doc.items.map((item) =>
		item.type === "stroke"
			? { ...item, width: round2(item.width), points: item.points.map(round2) }
			: { ...item, x: round2(item.x), y: round2(item.y) },
	);
	return JSON.stringify({ format: INK_FORMAT, version: INK_VERSION, canvas: doc.canvas, items });
}
