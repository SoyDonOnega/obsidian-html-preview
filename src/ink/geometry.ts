import type { InkItem, StrokeItem, TextItem } from "./model";

export interface Bounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export const TEXT_LINE_HEIGHT = 1.3;
const TEXT_CHAR_WIDTH = 0.56;
/** Sticky-note margin around its text, as a fraction of the font size. */
export const NOTE_PADDING = 0.5;

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

export function pointCount(points: number[]): number {
	return Math.floor(points.length / 3);
}

/** Pen radius for a pressure sample, so that a mouse (pressure 0.5) draws exactly `width`. */
export function pressureRadius(width: number, pressure: number): number {
	return (width / 2) * (0.5 + Math.min(1, Math.max(0, pressure)));
}

/**
 * Filled outline for a pressure-sensitive pen stroke (the GoodNotes "fountain pen" feel).
 * Offsets each sample along its normal by a pressure-scaled radius, smooths both
 * sides with quadratic curves and closes the ends with round caps.
 */
export function strokeOutlinePath(points: number[], width: number): string {
	const n = pointCount(points);
	if (n === 0) return "";
	const x0 = points[0]!;
	const y0 = points[1]!;
	if (n === 1 || isDot(points)) {
		const r = pressureRadius(width, points[2]!);
		return `M${fmt(x0 - r)},${fmt(y0)}a${fmt(r)},${fmt(r)} 0 1,0 ${fmt(r * 2)},0a${fmt(r)},${fmt(r)} 0 1,0 ${fmt(-r * 2)},0Z`;
	}

	const left: [number, number][] = [];
	const right: [number, number][] = [];
	const radii: number[] = [];
	for (let i = 0; i < n; i++) {
		const prev = Math.max(0, i - 1);
		const next = Math.min(n - 1, i + 1);
		let tx = points[next * 3]! - points[prev * 3]!;
		let ty = points[next * 3 + 1]! - points[prev * 3 + 1]!;
		const len = Math.hypot(tx, ty) || 1;
		tx /= len;
		ty /= len;
		const r = pressureRadius(width, points[i * 3 + 2]!);
		radii.push(r);
		const x = points[i * 3]!;
		const y = points[i * 3 + 1]!;
		left.push([x - ty * r, y + tx * r]);
		right.push([x + ty * r, y - tx * r]);
	}

	const parts: string[] = [`M${fmt(left[0]![0])},${fmt(left[0]![1])}`];
	appendSmooth(parts, left);
	const endR = radii[n - 1]!;
	const endRight = right[n - 1]!;
	parts.push(`A${fmt(endR)},${fmt(endR)} 0 0,0 ${fmt(endRight[0])},${fmt(endRight[1])}`);
	appendSmooth(parts, right.slice().reverse());
	const startR = radii[0]!;
	parts.push(`A${fmt(startR)},${fmt(startR)} 0 0,0 ${fmt(left[0]![0])},${fmt(left[0]![1])}Z`);
	return parts.join("");
}

function appendSmooth(parts: string[], pts: [number, number][]): void {
	if (pts.length === 1) return;
	if (pts.length === 2) {
		parts.push(`L${fmt(pts[1]![0])},${fmt(pts[1]![1])}`);
		return;
	}
	for (let i = 1; i < pts.length - 1; i++) {
		const [cx, cy] = pts[i]!;
		const [nx, ny] = pts[i + 1]!;
		parts.push(`Q${fmt(cx)},${fmt(cy)} ${fmt((cx + nx) / 2)},${fmt((cy + ny) / 2)}`);
	}
	const last = pts[pts.length - 1]!;
	parts.push(`L${fmt(last[0])},${fmt(last[1])}`);
}

function isDot(points: number[]): boolean {
	const b = boundsOfPoints(points);
	return b.maxX - b.minX < 0.5 && b.maxY - b.minY < 0.5;
}

/** Centerline path for constant-width strokes (highlighter, shapes). */
export function polylinePath(points: number[], closed = false): string {
	const n = pointCount(points);
	if (n === 0) return "";
	const parts = [`M${fmt(points[0]!)},${fmt(points[1]!)}`];
	if (n === 1) parts.push(`L${fmt(points[0]! + 0.01)},${fmt(points[1]!)}`);
	for (let i = 1; i < n; i++) parts.push(`L${fmt(points[i * 3]!)},${fmt(points[i * 3 + 1]!)}`);
	if (closed) parts.push("Z");
	return parts.join("");
}

export function boundsOfPoints(points: number[]): Bounds {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (let i = 0; i + 2 < points.length; i += 3) {
		const x = points[i]!;
		const y = points[i + 1]!;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	return { minX, minY, maxX, maxY };
}

export function textLines(item: TextItem): string[] {
	return item.text.split("\n");
}

export function textBounds(item: TextItem): Bounds {
	const lines = textLines(item);
	const longest = lines.reduce((max, line) => Math.max(max, line.length), 1);
	const pad = item.fill ? item.size * NOTE_PADDING : 0;
	return {
		minX: item.x - pad,
		minY: item.y - pad,
		maxX: item.x + longest * item.size * TEXT_CHAR_WIDTH + pad,
		maxY: item.y + lines.length * item.size * TEXT_LINE_HEIGHT + pad,
	};
}

export function itemBounds(item: InkItem): Bounds {
	if (item.type === "text") return textBounds(item);
	const b = boundsOfPoints(item.points);
	const pad = item.width / 2;
	return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

export function unionBounds(items: InkItem[]): Bounds | null {
	if (items.length === 0) return null;
	const out: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
	for (const item of items) {
		const b = itemBounds(item);
		out.minX = Math.min(out.minX, b.minX);
		out.minY = Math.min(out.minY, b.minY);
		out.maxX = Math.max(out.maxX, b.maxX);
		out.maxY = Math.max(out.maxY, b.maxY);
	}
	return out;
}

export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax;
	const dy = by - ay;
	const len2 = dx * dx + dy * dy;
	let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
	t = Math.max(0, Math.min(1, t));
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function strokeSegmentCount(stroke: StrokeItem): number {
	const n = pointCount(stroke.points);
	return stroke.closed && n > 2 ? n : n - 1;
}

/** Whether a circle of radius `r` at (x, y) touches the stroke. */
export function strokeHit(stroke: StrokeItem, x: number, y: number, r: number): boolean {
	const p = stroke.points;
	const n = pointCount(p);
	const reach = r + stroke.width / 2;
	if (n === 1) return Math.hypot(x - p[0]!, y - p[1]!) <= reach;
	const segments = strokeSegmentCount(stroke);
	for (let i = 0; i < segments; i++) {
		const j = (i + 1) % n;
		if (distanceToSegment(x, y, p[i * 3]!, p[i * 3 + 1]!, p[j * 3]!, p[j * 3 + 1]!) <= reach) return true;
	}
	return false;
}

export function itemHit(item: InkItem, x: number, y: number, r: number): boolean {
	if (item.type === "stroke") return strokeHit(item, x, y, r);
	const b = textBounds(item);
	return x >= b.minX - r && x <= b.maxX + r && y >= b.minY - r && y <= b.maxY + r;
}

/** Insert samples so no two consecutive points are further apart than `spacing`. */
export function densify(points: number[], spacing: number, closed = false): number[] {
	const n = pointCount(points);
	if (n < 2 || spacing <= 0) return points.slice();
	const out: number[] = [];
	const segments = closed && n > 2 ? n : n - 1;
	for (let i = 0; i < segments; i++) {
		const j = (i + 1) % n;
		const ax = points[i * 3]!;
		const ay = points[i * 3 + 1]!;
		const ap = points[i * 3 + 2]!;
		const bx = points[j * 3]!;
		const by = points[j * 3 + 1]!;
		const bp = points[j * 3 + 2]!;
		const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / spacing));
		for (let s = 0; s < steps; s++) {
			const t = s / steps;
			out.push(ax + (bx - ax) * t, ay + (by - ay) * t, ap + (bp - ap) * t);
		}
	}
	const last = closed && n > 2 ? 0 : n - 1;
	out.push(points[last * 3]!, points[last * 3 + 1]!, points[last * 3 + 2]!);
	return out;
}

/**
 * Precision eraser: cut the part of a stroke under the eraser and keep the
 * remaining runs as separate strokes. Returns null if the eraser missed.
 */
export function eraseFromStroke(
	stroke: StrokeItem,
	x: number,
	y: number,
	r: number,
	makeId: () => string,
): StrokeItem[] | null {
	if (!strokeHit(stroke, x, y, r)) return null;
	const reach = r + stroke.width / 2;
	const dense = densify(stroke.points, Math.max(0.5, reach / 3), stroke.closed);
	const runs: number[][] = [];
	let current: number[] = [];
	let removed = false;
	for (let i = 0; i + 2 < dense.length; i += 3) {
		const inside = Math.hypot(dense[i]! - x, dense[i + 1]! - y) <= reach;
		if (inside) {
			removed = true;
			if (current.length) runs.push(current);
			current = [];
		} else {
			current.push(dense[i]!, dense[i + 1]!, dense[i + 2]!);
		}
	}
	if (!removed) return null;
	const wrapsAround = stroke.closed && current.length > 0 && runs.length > 0 && runs[0]![0] === dense[0];
	if (wrapsAround) {
		// A cut loop is one open stroke: the tail run continues into the head run.
		runs[0] = current.concat(runs[0]!.slice(3));
	} else if (current.length) {
		runs.push(current);
	}

	return runs
		.filter((run) => pointCount(run) >= 2)
		.map((run) => {
			// A cut shape is plain ink from now on: no longer closed, no longer editable as that shape.
			const { closed: _closed, shape: _shape, ...rest } = stroke;
			return { ...rest, id: makeId(), points: run };
		});
}

/** How a selected item is edited: corner/side handles, one handle per vertex, or a font-size handle. */
export type EditMode = "box" | "vertices" | "text";

/** Strokes drawn with the Shape tool can be picked up and edited later. */
export function isEditableShape(item: InkItem): item is StrokeItem {
	return item.type === "stroke" && item.tool === "shape";
}

export function editModeOf(item: InkItem): EditMode {
	if (item.type === "text") return "text";
	// Rectangles and ellipses keep their form through the box; polygons and lines bend at their vertices.
	const s = item.shape;
	return s === "line" || s === "triangle" || s === "quad" || s === "polygon" ? "vertices" : "box";
}

/** Handle positions on a box: nw, n, ne, e, se, s, sw, w. */
export function boxHandles(b: Bounds): [number, number][] {
	const cx = (b.minX + b.maxX) / 2;
	const cy = (b.minY + b.maxY) / 2;
	return [
		[b.minX, b.minY],
		[cx, b.minY],
		[b.maxX, b.minY],
		[b.maxX, cy],
		[b.maxX, b.maxY],
		[cx, b.maxY],
		[b.minX, b.maxY],
		[b.minX, cy],
	];
}

/** Drag box handle `handle` (see `boxHandles`) to (x, y); the opposite edges stay put. */
export function resizeBounds(b: Bounds, handle: number, x: number, y: number, minSize = 2): Bounds {
	const out = { ...b };
	if (handle === 0 || handle === 6 || handle === 7) out.minX = Math.min(x, b.maxX - minSize);
	if (handle === 2 || handle === 3 || handle === 4) out.maxX = Math.max(x, b.minX + minSize);
	if (handle === 0 || handle === 1 || handle === 2) out.minY = Math.min(y, b.maxY - minSize);
	if (handle === 4 || handle === 5 || handle === 6) out.maxY = Math.max(y, b.minY + minSize);
	return out;
}

/** Map a stroke from one box onto another (each axis on its own); the stroke width stays. A flat axis only moves. */
export function resizeStroke(stroke: StrokeItem, from: Bounds, to: Bounds): StrokeItem {
	const w = from.maxX - from.minX;
	const h = from.maxY - from.minY;
	const kx = w > 1e-6 ? (to.maxX - to.minX) / w : 1;
	const ky = h > 1e-6 ? (to.maxY - to.minY) / h : 1;
	const points = stroke.points.slice();
	for (let i = 0; i + 2 < points.length; i += 3) {
		points[i] = to.minX + (points[i]! - from.minX) * kx;
		points[i + 1] = to.minY + (points[i + 1]! - from.minY) * ky;
	}
	return { ...stroke, points };
}

export function moveVertex(stroke: StrokeItem, index: number, x: number, y: number): StrokeItem {
	if (index < 0 || index >= pointCount(stroke.points)) return stroke;
	const points = stroke.points.slice();
	points[index * 3] = x;
	points[index * 3 + 1] = y;
	return { ...stroke, points };
}

/** Scale a text box's font about its top-left corner. */
export function scaleText(item: TextItem, s: number): TextItem {
	return { ...item, size: Math.min(200, Math.max(4, Math.round(item.size * s * 10) / 10)) };
}

export function translateItem<T extends InkItem>(item: T, dx: number, dy: number): T {
	if (item.type === "text") return { ...item, x: item.x + dx, y: item.y + dy };
	const points = item.points.slice();
	for (let i = 0; i + 2 < points.length; i += 3) {
		points[i] = points[i]! + dx;
		points[i + 1] = points[i + 1]! + dy;
	}
	return { ...item, points };
}

/** Ramer–Douglas–Peucker over flat x, y, p points; returns kept indices. */
export function simplifyIndices(points: number[], epsilon: number, from = 0, to = pointCount(points) - 1): number[] {
	if (to <= from) return [from];
	const keep = new Set<number>([from, to]);
	const stack: [number, number][] = [[from, to]];
	while (stack.length) {
		const [a, b] = stack.pop()!;
		let maxD = -1;
		let index = -1;
		for (let i = a + 1; i < b; i++) {
			const d = distanceToSegment(
				points[i * 3]!,
				points[i * 3 + 1]!,
				points[a * 3]!,
				points[a * 3 + 1]!,
				points[b * 3]!,
				points[b * 3 + 1]!,
			);
			if (d > maxD) {
				maxD = d;
				index = i;
			}
		}
		if (index >= 0 && maxD > epsilon) {
			keep.add(index);
			stack.push([a, index], [index, b]);
		}
	}
	return Array.from(keep).sort((x, y) => x - y);
}

export function pathLength(points: number[]): number {
	let total = 0;
	for (let i = 3; i + 2 < points.length; i += 3) {
		total += Math.hypot(points[i]! - points[i - 3]!, points[i + 1]! - points[i - 2]!);
	}
	return total;
}
