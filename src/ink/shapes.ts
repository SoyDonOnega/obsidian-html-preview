import { boundsOfPoints, densify, distanceToSegment, pathLength, pointCount, simplifyIndices } from "./geometry";
import type { ShapeKind } from "./model";

/**
 * Shape recognition in the spirit of GoodNotes' Shape tool: a rough freehand
 * stroke snaps to a line, triangle, rectangle/quadrilateral, ellipse or simple
 * polygon. Returns null when nothing fits well enough.
 */

export type { ShapeKind };

export interface RecognizedShape {
	kind: ShapeKind;
	/** Flat x, y, pressure triples (pressure fixed at 0.5). */
	points: number[];
	closed: boolean;
}

const ELLIPSE_SEGMENTS = 64;
const AXIS_SNAP_RADIANS = (10 * Math.PI) / 180;

export function recognizeShape(points: number[]): RecognizedShape | null {
	const n = pointCount(points);
	if (n < 2) return null;
	const b = boundsOfPoints(points);
	const w = b.maxX - b.minX;
	const h = b.maxY - b.minY;
	const diag = Math.hypot(w, h);
	if (diag < 8) return null;

	const length = pathLength(points);
	const sx = points[0]!;
	const sy = points[1]!;
	const ex = points[(n - 1) * 3]!;
	const ey = points[(n - 1) * 3 + 1]!;
	const gap = Math.hypot(ex - sx, ey - sy);

	if (gap > 0 && length / gap < 1.08) {
		return { kind: "line", points: snapLine(sx, sy, ex, ey), closed: false };
	}

	const closed = gap < Math.max(w, h) * 0.3;
	if (!closed) return null;

	const corners = closedCorners(points, diag * 0.07);
	const ellipseError = ellipseFitError(points, b);

	if (corners.length === 3) return { kind: "triangle", points: toTriples(corners), closed: true };
	if (corners.length === 4 && ellipseError > 0.12) return quadrilateral(corners);
	if (ellipseError < 0.2) return { kind: "ellipse", points: ellipsePoints(b), closed: true };
	if (corners.length >= 5 && corners.length <= 8) return { kind: "polygon", points: toTriples(corners), closed: true };
	return null;
}

/**
 * A nearly straight freehand pen or highlighter stroke as a clean two-point
 * line (axis-snapped like the Shape tool), or null. Short strokes (`minLength`)
 * and back-and-forth passes are left alone so handwriting is never touched.
 */
export function straightenStroke(points: number[], minLength: number): number[] | null {
	const n = pointCount(points);
	if (n < 2) return null;
	const sx = points[0]!;
	const sy = points[1]!;
	const ex = points[(n - 1) * 3]!;
	const ey = points[(n - 1) * 3 + 1]!;
	const chord = Math.hypot(ex - sx, ey - sy);
	if (chord < minLength || pathLength(points) / chord > 1.15) return null;
	let deviation = 0;
	let pressure = 0;
	for (let i = 0; i < n; i++) {
		deviation = Math.max(deviation, distanceToSegment(points[i * 3]!, points[i * 3 + 1]!, sx, sy, ex, ey));
		pressure += points[i * 3 + 2]!;
	}
	if (deviation > Math.max(3, chord * 0.06)) return null;
	const line = snapLine(sx, sy, ex, ey);
	line[2] = line[5] = pressure / n;
	return line;
}

function snapLine(sx: number, sy: number, ex: number, ey: number): number[] {
	const angle = Math.atan2(ey - sy, ex - sx);
	const quarter = Math.PI / 2;
	const nearest = Math.round(angle / quarter) * quarter;
	if (Math.abs(angle - nearest) < AXIS_SNAP_RADIANS) {
		if (Math.abs(Math.sin(nearest)) < 0.5) ey = sy;
		else ex = sx;
	}
	return [sx, sy, 0.5, ex, ey, 0.5];
}

/** Corner points of a closed freehand loop, start-point artefacts removed. */
function closedCorners(points: number[], epsilon: number): [number, number][] {
	const n = pointCount(points);
	const sx = points[0]!;
	const sy = points[1]!;
	let far = 0;
	let farD = -1;
	for (let i = 0; i < n; i++) {
		const d = Math.hypot(points[i * 3]! - sx, points[i * 3 + 1]! - sy);
		if (d > farD) {
			farD = d;
			far = i;
		}
	}
	const first = simplifyIndices(points, epsilon, 0, far);
	const second = simplifyIndices(points, epsilon, far, n - 1);
	const indices = [...first, ...second.slice(1)];
	let corners: [number, number][] = indices.map((i) => [points[i * 3]!, points[i * 3 + 1]!]);

	// The last sample sits next to the first one on a closed loop.
	if (corners.length > 1) {
		const [lx, ly] = corners[corners.length - 1]!;
		if (Math.hypot(lx - sx, ly - sy) < epsilon * 3) corners.pop();
	}

	// Drop vertices that lie on a straight edge (e.g. the start point mid-edge).
	let changed = true;
	while (changed && corners.length > 3) {
		changed = false;
		for (let i = 0; i < corners.length; i++) {
			const prev = corners[(i - 1 + corners.length) % corners.length]!;
			const next = corners[(i + 1) % corners.length]!;
			const cur = corners[i]!;
			if (distanceToSegment(cur[0], cur[1], prev[0], prev[1], next[0], next[1]) < epsilon) {
				corners = corners.filter((_, k) => k !== i);
				changed = true;
				break;
			}
		}
	}
	return corners;
}

/** Mean |(x/rx)² + (y/ry)² − 1| over evenly spaced samples against the bounding ellipse. */
export function ellipseFitError(points: number[], b = boundsOfPoints(points)): number {
	const rx = (b.maxX - b.minX) / 2;
	const ry = (b.maxY - b.minY) / 2;
	if (rx < 1 || ry < 1) return Infinity;
	const cx = b.minX + rx;
	const cy = b.minY + ry;
	const even = densify(points, Math.max(1, Math.max(rx, ry) / 20));
	let total = 0;
	let count = 0;
	for (let i = 0; i + 2 < even.length; i += 3) {
		const nx = (even[i]! - cx) / rx;
		const ny = (even[i + 1]! - cy) / ry;
		total += Math.abs(nx * nx + ny * ny - 1);
		count++;
	}
	return count ? total / count : Infinity;
}

function quadrilateral(corners: [number, number][]): RecognizedShape {
	const axisAligned = corners.every((c, i) => {
		const next = corners[(i + 1) % corners.length]!;
		const angle = Math.atan2(next[1] - c[1], next[0] - c[0]);
		const quarter = Math.PI / 2;
		return Math.abs(angle - Math.round(angle / quarter) * quarter) < AXIS_SNAP_RADIANS * 1.5;
	});
	if (!axisAligned) return { kind: "quad", points: toTriples(corners), closed: true };
	const xs = corners.map((c) => c[0]).sort((a, b) => a - b);
	const ys = corners.map((c) => c[1]).sort((a, b) => a - b);
	const left = (xs[0]! + xs[1]!) / 2;
	const right = (xs[2]! + xs[3]!) / 2;
	const top = (ys[0]! + ys[1]!) / 2;
	const bottom = (ys[2]! + ys[3]!) / 2;
	return {
		kind: "rectangle",
		points: toTriples([
			[left, top],
			[right, top],
			[right, bottom],
			[left, bottom],
		]),
		closed: true,
	};
}

function ellipsePoints(b: { minX: number; minY: number; maxX: number; maxY: number }): number[] {
	const rx = (b.maxX - b.minX) / 2;
	const ry = (b.maxY - b.minY) / 2;
	const cx = b.minX + rx;
	const cy = b.minY + ry;
	const out: number[] = [];
	for (let i = 0; i < ELLIPSE_SEGMENTS; i++) {
		const t = (i / ELLIPSE_SEGMENTS) * Math.PI * 2;
		out.push(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry, 0.5);
	}
	return out;
}

function toTriples(corners: [number, number][]): number[] {
	return corners.flatMap(([x, y]) => [x, y, 0.5]);
}
