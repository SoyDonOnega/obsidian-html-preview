import type { InkSettings, InkToolId } from "../constants";
import { parseBridgeMessage, pingMessage, scrollByMessage } from "./bridge";
import {
	eraseFromStroke,
	itemBounds,
	itemHit,
	itemInLasso,
	polylinePath,
	scaleItem,
	simplifyIndices,
	strokeOutlinePath,
	TEXT_LINE_HEIGHT,
	textLines,
	translateItem,
	type Bounds,
} from "./geometry";
import { InkHistory } from "./history";
import {
	emptyInkDocument,
	newItemId,
	parseInkDocument,
	serializeInkDocument,
	type InkDocument,
	type InkItem,
	type StrokeItem,
	type TextItem,
} from "./model";
import { recognizeShape } from "./shapes";
import { InkToolbar, presetFor } from "./toolbar";

const SVG_NS = "http://www.w3.org/2000/svg";
const HOLD_MS = 550;
const HOLD_TOLERANCE_PX = 3;
const SAVE_DELAY_MS = 700;
const LASER_FADE_MS = 900;
const LASER_COLOR = "#ff3b30";

export interface InkLayerHost {
	settings(): InkSettings;
	/** Persist plugin settings (debounced by the host). */
	saveSettings(): void;
	/** Write the sidecar; never called with an unchanged document. */
	save(json: string): Promise<void>;
	onEditingChange(editing: boolean): void;
}

type Gesture =
	| { kind: "draw"; pointerId: number; tool: "pen" | "highlighter" | "shape" | "laser"; points: number[]; el: SVGPathElement; snapped: boolean; holdTimer: number; lastMove: [number, number] }
	| { kind: "erase"; pointerId: number; last: [number, number]; changed: boolean }
	| { kind: "lasso"; pointerId: number; polygon: number[]; el: SVGPathElement }
	| { kind: "move"; pointerId: number; start: [number, number]; dx: number; dy: number }
	| { kind: "resize"; pointerId: number; origin: [number, number]; startSize: number; scale: number }
	| { kind: "pan"; pointerId: number };

interface Rendered {
	item: InkItem;
	el: SVGElement;
}

/**
 * GoodNotes-style annotation layer drawn *over* the sandboxed preview.
 *
 * Ink lives in Obsidian's DOM (never inside the untrusted frame); the frame's
 * scroll position arrives through the bridge so ink stays glued to the page.
 * Once a page has ink its layout width is locked and scaled to fit, the way
 * GoodNotes treats an imported document as a fixed page.
 */
export class InkLayer {
	private doc: InkDocument;
	private readonly history = new InkHistory();
	private readonly svg: SVGSVGElement;
	private readonly root: SVGGElement;
	private readonly highlightGroup: SVGGElement;
	private readonly inkGroup: SVGGElement;
	private readonly overlayGroup: SVGGElement;
	private readonly toolbar: InkToolbar;
	private readonly rendered = new Map<string, Rendered>();
	private readonly win: Window;
	private readonly resizeObserver: ResizeObserver;
	private readonly touches = new Map<number, [number, number]>();
	private scroll = { x: 0, y: 0 };
	private scale = 1;
	private editingOn = false;
	private visibleOn = true;
	private gesture: Gesture | null = null;
	private selection = new Set<string>();
	private textEditor: { el: HTMLTextAreaElement; item: TextItem; existing: boolean } | null = null;
	private eraserCursor: SVGCircleElement | null = null;
	private saveTimer = 0;
	private dirty = false;
	private destroyed = false;
	/** Last JSON written or loaded, to recognize our own vault modify events. */
	lastSerialized: string | null;

	constructor(
		private readonly stage: HTMLElement,
		private readonly iframe: HTMLIFrameElement,
		private readonly host: InkLayerHost,
		initialJson: string | null,
	) {
		this.doc = (initialJson && parseInkDocument(initialJson)) || emptyInkDocument();
		this.lastSerialized = initialJson;
		this.win = stage.ownerDocument.defaultView ?? window;

		stage.addClass("html-preview-stage");
		stage.tabIndex = -1;
		this.svg = stage.ownerDocument.createElementNS(SVG_NS, "svg");
		this.svg.classList.add("html-preview-ink");
		this.svg.setAttribute("aria-hidden", "true");
		stage.appendChild(this.svg);
		this.root = this.group(this.svg, "html-preview-ink-root");
		this.highlightGroup = this.group(this.root, "html-preview-ink-highlights");
		this.inkGroup = this.group(this.root, "html-preview-ink-strokes");
		this.overlayGroup = this.group(this.root, "html-preview-ink-overlay");

		this.toolbar = new InkToolbar(stage, {
			selectTool: (tool) => this.setTool(tool),
			selectColor: (index) => this.updatePreset((p) => (p.color = index)),
			editColor: (index, color) =>
				this.updatePreset((p) => {
					p.colors[index] = color;
					p.color = index;
				}),
			selectWidth: (index) => this.updatePreset((p) => (p.width = index)),
			toggle: (option) => {
				const s = this.host.settings();
				if (option === "partialEraser") s.eraserMode = s.eraserMode === "partial" ? "stroke" : "partial";
				else s[option] = !s[option];
				this.host.saveSettings();
				this.refreshToolbar();
			},
			undo: () => this.undo(),
			redo: () => this.redo(),
			recolorSelection: (color) => this.recolorSelection(color),
			duplicateSelection: () => this.duplicateSelection(),
			deleteSelection: () => this.deleteSelection(),
			clearAll: () => this.commit([]),
			done: () => this.setEditing(false),
		});

		this.svg.addEventListener("pointerdown", this.onPointerDown);
		this.svg.addEventListener("pointermove", this.onPointerMove);
		this.svg.addEventListener("pointerup", this.onPointerUp);
		this.svg.addEventListener("pointercancel", this.onPointerCancel);
		this.svg.addEventListener("pointerleave", this.hideEraserCursor);
		this.svg.addEventListener("wheel", this.onWheel, { passive: false });
		this.svg.addEventListener("contextmenu", (e) => this.editingOn && e.preventDefault());
		stage.addEventListener("keydown", this.onKeyDown);
		this.win.addEventListener("message", this.onMessage);
		iframe.addEventListener("load", this.ping);

		this.resizeObserver = new ResizeObserver(() => this.layout());
		this.resizeObserver.observe(stage);

		this.layout();
		this.renderItems();
		this.refreshToolbar();
		this.setEditing(false);
	}

	get editing(): boolean {
		return this.editingOn;
	}

	get isDirty(): boolean {
		return this.dirty;
	}

	setEditing(on: boolean): void {
		if (on && !this.visibleOn) this.setVisible(true);
		this.editingOn = on;
		this.stage.toggleClass("is-annotating", on);
		this.toolbar.el.toggleClass("is-hidden", !on);
		if (!on) {
			this.cancelGesture();
			this.commitTextEditor();
			this.setSelection([]);
			this.hideEraserCursor();
		} else {
			this.stage.focus({ preventScroll: true });
		}
		this.refreshCursor();
		this.host.onEditingChange(on);
	}

	setVisible(on: boolean): void {
		this.visibleOn = on;
		this.svg.toggleClass("is-hidden", !on);
		if (!on && this.editingOn) this.setEditing(false);
	}

	toggleVisible(): void {
		this.setVisible(!this.visibleOn);
	}

	undo(): void {
		this.commitTextEditor();
		const items = this.history.undo(this.doc.items);
		if (items) this.applyItems(items);
	}

	redo(): void {
		this.commitTextEditor();
		const items = this.history.redo(this.doc.items);
		if (items) this.applyItems(items);
	}

	/** Reload after the sidecar changed outside this view (sync, another pane). */
	replaceFromDisk(json: string): void {
		if (this.dirty || json === this.lastSerialized) return;
		const parsed = parseInkDocument(json);
		if (!parsed) return;
		this.lastSerialized = json;
		this.doc = parsed;
		this.history.clear();
		this.setSelection([]);
		this.layout();
		this.renderItems();
		this.refreshToolbar();
	}

	async flush(): Promise<void> {
		this.win.clearTimeout(this.saveTimer);
		this.saveTimer = 0;
		if (!this.dirty) return;
		const json = serializeInkDocument(this.doc);
		this.dirty = false;
		if (json === this.lastSerialized) return;
		this.lastSerialized = json;
		try {
			await this.host.save(json);
		} catch (error) {
			this.dirty = true;
			console.error("HTML Preview: failed to save annotations", error);
		}
	}

	destroy(): void {
		if (this.destroyed) return;
		this.commitTextEditor();
		void this.flush();
		this.destroyed = true;
		this.cancelGesture();
		this.resizeObserver.disconnect();
		this.win.removeEventListener("message", this.onMessage);
		this.iframe.removeEventListener("load", this.ping);
		this.stage.removeEventListener("keydown", this.onKeyDown);
		this.svg.remove();
		this.toolbar.el.remove();
		this.stage.removeClass("html-preview-stage", "is-annotating", "has-fixed-page");
		this.iframe.style.removeProperty("width");
		this.iframe.style.removeProperty("height");
		this.iframe.style.removeProperty("transform");
	}

	// ── Layout & scroll ────────────────────────────────────────────────

	private layout(): void {
		const width = this.stage.clientWidth;
		const height = this.stage.clientHeight;
		const pageWidth = this.doc.canvas.width;
		this.stage.toggleClass("has-fixed-page", pageWidth !== null);
		if (pageWidth && width > 0) {
			this.scale = width / pageWidth;
			this.iframe.style.width = `${pageWidth}px`;
			this.iframe.style.height = `${height / this.scale}px`;
			this.iframe.style.transform = `scale(${this.scale})`;
		} else {
			this.scale = 1;
			this.iframe.style.removeProperty("width");
			this.iframe.style.removeProperty("height");
			this.iframe.style.removeProperty("transform");
		}
		this.applyTransform();
	}

	private applyTransform(): void {
		const s = this.scale;
		this.root.setAttribute("transform", `scale(${s}) translate(${-this.scroll.x} ${-this.scroll.y})`);
		this.renderSelection();
		this.positionTextEditor();
	}

	private readonly onMessage = (event: MessageEvent): void => {
		if (event.source !== this.iframe.contentWindow) return;
		const message = parseBridgeMessage(event.data);
		if (!message) return;
		this.scroll = { x: message.x, y: message.y };
		this.applyTransform();
	};

	private readonly ping = (): void => {
		this.iframe.contentWindow?.postMessage(pingMessage(), "*");
	};

	private scrollFrameBy(dx: number, dy: number): void {
		this.iframe.contentWindow?.postMessage(scrollByMessage(dx, dy), "*");
	}

	private readonly onWheel = (event: WheelEvent): void => {
		if (!this.editingOn) return;
		event.preventDefault();
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.stage.clientHeight : 1;
		this.scrollFrameBy((event.deltaX * unit) / this.scale, (event.deltaY * unit) / this.scale);
	};

	private toDoc(event: PointerEvent | MouseEvent): [number, number] {
		const rect = this.svg.getBoundingClientRect();
		return [(event.clientX - rect.left) / this.scale + this.scroll.x, (event.clientY - rect.top) / this.scale + this.scroll.y];
	}

	/** Lock the page width the first time ink is added, so later window sizes keep it aligned. */
	private lockPageWidth(): void {
		if (this.doc.canvas.width !== null) return;
		const width = Math.round(this.stage.clientWidth);
		if (width < 100) return;
		this.doc = { ...this.doc, canvas: { width } };
		this.layout();
	}

	// ── Tools & settings ──────────────────────────────────────────────

	private get tool(): InkToolId {
		return this.host.settings().tool;
	}

	private setTool(tool: InkToolId): void {
		this.commitTextEditor();
		if (tool !== "lasso") this.setSelection([]);
		this.host.settings().tool = tool;
		this.host.saveSettings();
		this.hideEraserCursor();
		this.refreshCursor();
		this.refreshToolbar();
	}

	private updatePreset(change: (preset: InkSettings["tools"]["pen"]) => void): void {
		const preset = presetFor(this.tool);
		if (!preset) return;
		change(this.host.settings().tools[preset]);
		this.host.saveSettings();
		if (this.textEditor && preset === "text") this.styleTextEditor();
		this.refreshToolbar();
	}

	private current(tool: "pen" | "highlighter" | "shape" | "text" | "eraser"): { color: string; width: number } {
		const preset = this.host.settings().tools[tool];
		return { color: preset.colors[preset.color] ?? "#000000", width: preset.widths[preset.width] ?? 2 };
	}

	private refreshToolbar(): void {
		this.toolbar.update({
			settings: this.host.settings(),
			canUndo: this.history.canUndo,
			canRedo: this.history.canRedo,
			hasSelection: this.selection.size > 0,
		});
	}

	private refreshCursor(): void {
		this.stage.dataset.inkTool = this.editingOn ? this.tool : "";
	}

	// ── Document changes ──────────────────────────────────────────────

	private commit(items: InkItem[]): void {
		this.history.push(this.doc.items);
		this.applyItems(items);
	}

	private applyItems(items: InkItem[]): void {
		if (items.length) this.lockPageWidth();
		this.doc = { ...this.doc, items };
		this.renderItems();
		const alive = new Set(items.map((item) => item.id));
		this.setSelection(Array.from(this.selection).filter((id) => alive.has(id)));
		this.markDirty();
	}

	private markDirty(): void {
		this.dirty = true;
		this.win.clearTimeout(this.saveTimer);
		this.saveTimer = this.win.setTimeout(() => void this.flush(), SAVE_DELAY_MS);
	}

	private replaceItems(map: Map<string, InkItem | null>): InkItem[] {
		const out: InkItem[] = [];
		for (const item of this.doc.items) {
			if (!map.has(item.id)) out.push(item);
			else {
				const next = map.get(item.id);
				if (next) out.push(next);
			}
		}
		return out;
	}

	// ── Rendering ─────────────────────────────────────────────────────

	private renderItems(): void {
		const alive = new Set<string>();
		const order = { highlights: [] as SVGElement[], ink: [] as SVGElement[] };
		for (const item of this.doc.items) {
			alive.add(item.id);
			let entry = this.rendered.get(item.id);
			if (!entry || entry.item !== item) {
				entry?.el.remove();
				entry = { item, el: this.createItemElement(item) };
				entry.el.classList.toggle("is-selected", this.selection.has(item.id));
				this.rendered.set(item.id, entry);
			}
			(item.type === "stroke" && item.tool === "highlighter" ? order.highlights : order.ink).push(entry.el);
		}
		for (const [id, entry] of this.rendered) {
			if (!alive.has(id)) {
				entry.el.remove();
				this.rendered.delete(id);
			}
		}
		this.reorder(this.highlightGroup, order.highlights);
		this.reorder(this.inkGroup, order.ink);
		this.renderSelection();
	}

	private reorder(group: SVGGElement, expected: SVGElement[]): void {
		let cursor = group.firstChild;
		for (const el of expected) {
			if (cursor === el) {
				cursor = cursor.nextSibling;
				continue;
			}
			group.insertBefore(el, cursor);
		}
		while (cursor) {
			const next = cursor.nextSibling;
			cursor.remove();
			cursor = next;
		}
	}

	private createItemElement(item: InkItem): SVGElement {
		if (item.type === "text") {
			const text = this.svgEl("text", { x: item.x, y: item.y, fill: item.color, "font-size": item.size });
			text.classList.add("html-preview-ink-text");
			textLines(item).forEach((line, i) => {
				const span = this.svgEl("tspan", { x: item.x, dy: i === 0 ? item.size : item.size * TEXT_LINE_HEIGHT });
				span.textContent = line || " ";
				text.appendChild(span);
			});
			return text;
		}
		return this.strokeElement(item);
	}

	private strokeElement(stroke: Pick<StrokeItem, "tool" | "color" | "width" | "points" | "closed">, el?: SVGPathElement): SVGPathElement {
		const path = el ?? this.svgEl("path", {});
		if (stroke.tool === "pen") {
			path.setAttribute("d", strokeOutlinePath(stroke.points, stroke.width));
			path.setAttribute("fill", stroke.color);
			path.removeAttribute("stroke");
		} else {
			path.setAttribute("d", polylinePath(stroke.points, stroke.closed));
			path.setAttribute("fill", "none");
			path.setAttribute("stroke", stroke.color);
			path.setAttribute("stroke-width", String(stroke.width));
			path.setAttribute("stroke-linejoin", "round");
			path.setAttribute("stroke-linecap", stroke.tool === "highlighter" ? "butt" : "round");
		}
		return path;
	}

	private boundsOf(item: InkItem): Bounds {
		if (item.type === "text") {
			const el = this.rendered.get(item.id)?.el as SVGGraphicsElement | undefined;
			try {
				const box = el?.getBBox();
				if (box && box.width > 0) return { minX: box.x, minY: box.y, maxX: box.x + box.width, maxY: box.y + box.height };
			} catch {
				// Not rendered (hidden layer); fall back to the estimate.
			}
		}
		return itemBounds(item);
	}

	private selectionBounds(): Bounds | null {
		let out: Bounds | null = null;
		for (const item of this.doc.items) {
			if (!this.selection.has(item.id)) continue;
			const b = this.boundsOf(item);
			out = out
				? { minX: Math.min(out.minX, b.minX), minY: Math.min(out.minY, b.minY), maxX: Math.max(out.maxX, b.maxX), maxY: Math.max(out.maxY, b.maxY) }
				: b;
		}
		return out;
	}

	private renderSelection(): void {
		for (const el of Array.from(this.overlayGroup.querySelectorAll(".html-preview-ink-selection"))) el.remove();
		const b = this.selectionBounds();
		if (!b) return;
		const g = this.gesture;
		let { minX, minY, maxX, maxY } = b;
		const pad = 6 / this.scale;
		if (g?.kind === "move") {
			minX += g.dx;
			maxX += g.dx;
			minY += g.dy;
			maxY += g.dy;
		} else if (g?.kind === "resize") {
			maxX = minX + (maxX - minX) * g.scale;
			maxY = minY + (maxY - minY) * g.scale;
		}
		const group = this.group(this.overlayGroup, "html-preview-ink-selection");
		group.appendChild(
			this.svgEl("rect", {
				x: minX - pad,
				y: minY - pad,
				width: maxX - minX + pad * 2,
				height: maxY - minY + pad * 2,
				"stroke-width": 1.5 / this.scale,
				"stroke-dasharray": `${6 / this.scale} ${4 / this.scale}`,
			}),
		);
		const handle = this.svgEl("circle", { cx: maxX + pad, cy: maxY + pad, r: 7 / this.scale, "stroke-width": 1.5 / this.scale });
		handle.classList.add("html-preview-ink-handle");
		group.appendChild(handle);
	}

	private setSelection(ids: string[]): void {
		this.selection = new Set(ids);
		for (const [id, entry] of this.rendered) entry.el.classList.toggle("is-selected", this.selection.has(id));
		this.renderSelection();
		this.refreshToolbar();
	}

	private previewSelectionTransform(transform: string | null): void {
		for (const id of this.selection) {
			const el = this.rendered.get(id)?.el;
			if (!el) continue;
			if (transform) el.setAttribute("transform", transform);
			else el.removeAttribute("transform");
		}
	}

	// ── Pointer input ─────────────────────────────────────────────────

	private readonly onPointerDown = (event: PointerEvent): void => {
		if (!this.editingOn || this.destroyed) return;
		// Focusing the stage blurs (and commits) an open text box; that tap only closes it.
		const closingText = this.textEditor !== null;
		this.stage.focus({ preventScroll: true });
		this.commitTextEditor();

		if (event.pointerType === "touch") {
			this.touches.set(event.pointerId, [event.clientX, event.clientY]);
			const settings = this.host.settings();
			if (settings.stylusOnly || this.touches.size > 1) {
				// Second finger: abandon the stroke the first finger started and pan instead.
				this.cancelGesture();
				this.gesture = { kind: "pan", pointerId: event.pointerId };
				return;
			}
		}
		if (this.gesture) return;
		if (event.pointerType === "mouse" && event.button !== 0) return;
		event.preventDefault();
		this.svg.setPointerCapture(event.pointerId);

		const point = this.toDoc(event);
		// A stylus' eraser end (or eraser button) erases regardless of the selected tool.
		const tool: InkToolId = event.pointerType === "pen" && (event.buttons & 32) !== 0 ? "eraser" : this.tool;

		switch (tool) {
			case "pen":
			case "highlighter":
			case "shape":
			case "laser":
				this.startDraw(event, tool, point);
				break;
			case "eraser":
				this.gesture = { kind: "erase", pointerId: event.pointerId, last: point, changed: false };
				this.eraseAt(point, point);
				this.showEraserCursor(point);
				break;
			case "lasso":
				this.startLasso(event, point);
				break;
			case "text":
				if (!closingText) this.openTextEditorAt(point);
				break;
		}
	};

	private readonly onPointerMove = (event: PointerEvent): void => {
		if (!this.editingOn) return;
		const g = this.gesture;
		if (event.pointerType === "touch" && this.touches.has(event.pointerId)) {
			const prev = this.touches.get(event.pointerId)!;
			this.touches.set(event.pointerId, [event.clientX, event.clientY]);
			if (g?.kind === "pan") {
				// Average finger movement, like a two-finger scroll.
				const n = this.touches.size;
				this.scrollFrameBy((prev[0] - event.clientX) / n / this.scale, (prev[1] - event.clientY) / n / this.scale);
				return;
			}
		}
		if (this.tool === "eraser" && (!g || g.kind === "erase")) this.showEraserCursor(this.toDoc(event));
		if (!g || g.pointerId !== event.pointerId) return;

		const samples = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
		const events = samples.length ? samples : [event];
		switch (g.kind) {
			case "draw":
				for (const e of events) this.extendDraw(g, e);
				this.updateLiveStroke(g);
				break;
			case "erase":
				for (const e of events) {
					const point = this.toDoc(e);
					this.eraseAt(g.last, point);
					g.last = point;
				}
				break;
			case "lasso": {
				for (const e of events) g.polygon.push(...this.toDoc(e));
				let d = "";
				for (let i = 0; i + 1 < g.polygon.length; i += 2) d += `${i ? "L" : "M"}${g.polygon[i]},${g.polygon[i + 1]}`;
				g.el.setAttribute("d", `${d}Z`);
				break;
			}
			case "move": {
				const [x, y] = this.toDoc(event);
				g.dx = x - g.start[0];
				g.dy = y - g.start[1];
				this.previewSelectionTransform(`translate(${g.dx} ${g.dy})`);
				this.renderSelection();
				break;
			}
			case "resize": {
				const [x, y] = this.toDoc(event);
				const [ox, oy] = g.origin;
				// Project the pointer onto the diagonal for a uniform scale.
				g.scale = Math.max(0.1, Math.hypot(x - ox, y - oy) / g.startSize);
				this.previewSelectionTransform(`translate(${ox} ${oy}) scale(${g.scale}) translate(${-ox} ${-oy})`);
				this.renderSelection();
				break;
			}
		}
	};

	private readonly onPointerUp = (event: PointerEvent): void => {
		this.touches.delete(event.pointerId);
		const g = this.gesture;
		if (!g || g.pointerId !== event.pointerId) return;
		this.gesture = null;
		switch (g.kind) {
			case "draw":
				this.finishDraw(g);
				break;
			case "erase":
				break;
			case "lasso":
				g.el.remove();
				this.setSelection(this.doc.items.filter((item) => itemInLasso(item, g.polygon)).map((item) => item.id));
				break;
			case "move":
				this.previewSelectionTransform(null);
				if (Math.hypot(g.dx, g.dy) > 0.5) this.transformSelection((item) => translateItem(item, g.dx, g.dy));
				else this.renderSelection();
				break;
			case "resize":
				this.previewSelectionTransform(null);
				if (Math.abs(g.scale - 1) > 0.005) this.transformSelection((item) => scaleItem(item, g.origin[0], g.origin[1], g.scale));
				else this.renderSelection();
				break;
			case "pan":
				break;
		}
	};

	private readonly onPointerCancel = (event: PointerEvent): void => {
		this.touches.delete(event.pointerId);
		if (this.gesture?.pointerId === event.pointerId) this.cancelGesture();
	};

	private cancelGesture(): void {
		const g = this.gesture;
		this.gesture = null;
		if (!g) return;
		if (g.kind === "draw") {
			this.win.clearTimeout(g.holdTimer);
			g.el.remove();
		} else if (g.kind === "lasso") {
			g.el.remove();
		} else if (g.kind === "move" || g.kind === "resize") {
			this.previewSelectionTransform(null);
			this.renderSelection();
		}
	}

	// ── Drawing ───────────────────────────────────────────────────────

	private pressureOf(event: PointerEvent): number {
		if (event.pointerType !== "pen") return 0.5;
		return Math.max(0.05, Math.min(1, event.pressure || 0.5));
	}

	private startDraw(event: PointerEvent, tool: "pen" | "highlighter" | "shape" | "laser", point: [number, number]): void {
		const el = this.svgEl("path", {});
		if (tool === "laser") {
			el.classList.add("html-preview-ink-laser");
			this.overlayGroup.appendChild(el);
		} else {
			(tool === "highlighter" ? this.highlightGroup : this.inkGroup).appendChild(el);
		}
		this.gesture = {
			kind: "draw",
			pointerId: event.pointerId,
			tool,
			points: [point[0], point[1], this.pressureOf(event)],
			el,
			snapped: false,
			holdTimer: 0,
			lastMove: [event.clientX, event.clientY],
		};
		this.armHold(this.gesture);
		this.updateLiveStroke(this.gesture);
	}

	private extendDraw(g: Extract<Gesture, { kind: "draw" }>, event: PointerEvent): void {
		const [x, y] = this.toDoc(event);
		const n = g.points.length;

		if (Math.hypot(event.clientX - g.lastMove[0], event.clientY - g.lastMove[1]) > HOLD_TOLERANCE_PX) {
			g.lastMove = [event.clientX, event.clientY];
			if (!g.snapped) this.armHold(g);
		}

		if (g.snapped) {
			// After a hold-snap to a line, keep dragging the end point (GoodNotes behavior).
			if (g.points.length === 6 && !this.isClosedShape(g)) g.points.splice(3, 3, x, y, 0.5);
			return;
		}
		if (g.tool === "highlighter" && (this.host.settings().straightHighlighter || event.shiftKey)) {
			g.points.splice(3, g.points.length - 3, x, y, 0.5);
			return;
		}
		// Raw samples (the outline is smoothed when drawn), so shape recognition sees real corners.
		if (Math.hypot(x - g.points[n - 3]!, y - g.points[n - 2]!) < 0.75 / this.scale) return;
		g.points.push(x, y, this.pressureOf(event));
	}

	private isClosedShape(g: Extract<Gesture, { kind: "draw" }>): boolean {
		return g.el.dataset.closed === "true";
	}

	private armHold(g: Extract<Gesture, { kind: "draw" }>): void {
		this.win.clearTimeout(g.holdTimer);
		const settings = this.host.settings();
		const holdable = (g.tool === "pen" && settings.drawAndHold) || g.tool === "highlighter" || g.tool === "shape";
		if (!holdable) return;
		g.holdTimer = this.win.setTimeout(() => {
			if (this.gesture !== g || g.points.length < 6) return;
			const shape = g.tool === "highlighter" ? null : recognizeShape(g.points);
			const n = g.points.length;
			g.points = shape ? shape.points : [g.points[0]!, g.points[1]!, 0.5, g.points[n - 3]!, g.points[n - 2]!, 0.5];
			g.el.dataset.closed = String(shape?.closed ?? false);
			g.snapped = true;
			this.updateLiveStroke(g);
		}, HOLD_MS);
	}

	/** Color and size come from the tool's preset; a hold-snapped pen stroke renders as a shape in pen colors. */
	private styleOf(g: Extract<Gesture, { kind: "draw" }>): Pick<StrokeItem, "tool" | "color" | "width" | "closed"> {
		if (g.tool === "laser") return { tool: "shape", color: LASER_COLOR, width: 4 / this.scale };
		const { color, width } = this.current(g.tool);
		const tool = g.tool === "pen" && g.snapped ? "shape" : g.tool;
		return { tool, color, width, closed: this.isClosedShape(g) };
	}

	private updateLiveStroke(g: Extract<Gesture, { kind: "draw" }>): void {
		this.strokeElement({ ...this.styleOf(g), points: g.points }, g.el);
	}

	private finishDraw(g: Extract<Gesture, { kind: "draw" }>): void {
		this.win.clearTimeout(g.holdTimer);
		if (g.tool === "laser") {
			const el = g.el;
			el.classList.add("is-fading");
			this.win.setTimeout(() => el.remove(), LASER_FADE_MS);
			return;
		}
		g.el.remove();

		const style = this.styleOf(g);
		let points = g.points;
		let closed = style.closed;
		if (g.tool === "shape" && !g.snapped) {
			const shape = recognizeShape(points);
			if (shape) {
				points = shape.points;
				closed = shape.closed;
			} else {
				points = simplifyIndices(points, 1 / this.scale).flatMap((i) => [points[i * 3]!, points[i * 3 + 1]!, 0.5]);
			}
		}
		// A tap is a dot for the pen, but nothing for line-based tools.
		if (points.length === 3 && g.tool !== "pen") return;
		const item: StrokeItem = { type: "stroke", id: newItemId(), tool: style.tool, color: style.color, width: style.width, points };
		if (closed) item.closed = true;
		this.commit([...this.doc.items, item]);
	}

	// ── Eraser ────────────────────────────────────────────────────────

	private eraseAt(from: [number, number], to: [number, number]): void {
		const g = this.gesture;
		if (!g || g.kind !== "erase") return;
		const settings = this.host.settings();
		const radius = this.current("eraser").width / this.scale;
		const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (radius / 2)));
		let items = this.doc.items;
		let changed = false;
		for (let s = 1; s <= steps; s++) {
			const x = from[0] + ((to[0] - from[0]) * s) / steps;
			const y = from[1] + ((to[1] - from[1]) * s) / steps;
			const next: InkItem[] = [];
			for (const item of items) {
				const erasable = !settings.eraseHighlighterOnly || (item.type === "stroke" && item.tool === "highlighter");
				if (!erasable || !itemHit(item, x, y, radius)) {
					next.push(item);
					continue;
				}
				changed = true;
				if (settings.eraserMode === "partial" && item.type === "stroke") {
					next.push(...(eraseFromStroke(item, x, y, radius, newItemId) ?? [item]));
				}
			}
			items = next;
		}
		if (!changed) return;
		// One undo step per eraser gesture.
		if (!g.changed) this.history.push(this.doc.items);
		g.changed = true;
		this.applyItems(items);
	}

	private showEraserCursor(point: [number, number]): void {
		if (!this.eraserCursor) {
			this.eraserCursor = this.svgEl("circle", {});
			this.eraserCursor.classList.add("html-preview-ink-eraser");
			this.overlayGroup.appendChild(this.eraserCursor);
		}
		const r = this.current("eraser").width / this.scale;
		this.eraserCursor.setAttribute("cx", String(point[0]));
		this.eraserCursor.setAttribute("cy", String(point[1]));
		this.eraserCursor.setAttribute("r", String(r));
		this.eraserCursor.setAttribute("stroke-width", String(1 / this.scale));
	}

	private readonly hideEraserCursor = (): void => {
		this.eraserCursor?.remove();
		this.eraserCursor = null;
	};

	// ── Lasso & selection ─────────────────────────────────────────────

	private startLasso(event: PointerEvent, point: [number, number]): void {
		const b = this.selectionBounds();
		if (b) {
			const pad = 6 / this.scale;
			const handle = [b.maxX + pad, b.maxY + pad];
			if (Math.hypot(point[0] - handle[0]!, point[1] - handle[1]!) <= 12 / this.scale) {
				const startSize = Math.max(1, Math.hypot(b.maxX - b.minX, b.maxY - b.minY));
				this.gesture = { kind: "resize", pointerId: event.pointerId, origin: [b.minX, b.minY], startSize, scale: 1 };
				return;
			}
			if (point[0] >= b.minX - pad && point[0] <= b.maxX + pad && point[1] >= b.minY - pad && point[1] <= b.maxY + pad) {
				this.gesture = { kind: "move", pointerId: event.pointerId, start: point, dx: 0, dy: 0 };
				return;
			}
		}
		this.setSelection([]);
		const el = this.svgEl("path", { "stroke-width": 1.5 / this.scale, "stroke-dasharray": `${5 / this.scale} ${4 / this.scale}` });
		el.classList.add("html-preview-ink-lasso");
		this.overlayGroup.appendChild(el);
		this.gesture = { kind: "lasso", pointerId: event.pointerId, polygon: [...point], el };
	}

	private transformSelection(change: (item: InkItem) => InkItem): void {
		const map = new Map<string, InkItem | null>();
		for (const item of this.doc.items) if (this.selection.has(item.id)) map.set(item.id, change(item));
		if (map.size) this.commit(this.replaceItems(map));
	}

	private recolorSelection(color: string): void {
		this.transformSelection((item) => ({ ...item, color }));
	}

	private duplicateSelection(): void {
		const offset = 16;
		const copies = this.doc.items
			.filter((item) => this.selection.has(item.id))
			.map((item) => ({ ...translateItem(item, offset, offset), id: newItemId() }));
		if (!copies.length) return;
		this.commit([...this.doc.items, ...copies]);
		this.setSelection(copies.map((item) => item.id));
	}

	private deleteSelection(): void {
		if (!this.selection.size) return;
		this.commit(this.doc.items.filter((item) => !this.selection.has(item.id)));
	}

	// ── Text boxes ────────────────────────────────────────────────────

	private openTextEditorAt(point: [number, number]): void {
		const hit = [...this.doc.items].reverse().find((item): item is TextItem => item.type === "text" && itemHit(item, point[0], point[1], 2));
		const { color, width } = this.current("text");
		const item: TextItem = hit ?? { type: "text", id: newItemId(), x: point[0], y: point[1] - width / 2, text: "", color, size: width };
		const el = this.stage.createEl("textarea", { cls: "html-preview-ink-text-editor" });
		el.value = item.text;
		el.spellcheck = true;
		el.addEventListener("pointerdown", (e) => e.stopPropagation());
		el.addEventListener("input", () => this.sizeTextEditor());
		el.addEventListener("blur", () => this.commitTextEditor());
		el.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
				e.preventDefault();
				this.commitTextEditor();
				this.stage.focus({ preventScroll: true });
			}
		});
		this.textEditor = { el, item, existing: !!hit };
		if (hit) this.rendered.get(hit.id)?.el.classList.add("is-editing");
		this.styleTextEditor();
		this.positionTextEditor();
		this.sizeTextEditor();
		// Focus after the pointerdown that opened it finishes.
		this.win.setTimeout(() => el.focus(), 0);
	}

	private styleTextEditor(): void {
		const editor = this.textEditor;
		if (!editor) return;
		if (!editor.existing) {
			const { color, width } = this.current("text");
			editor.item = { ...editor.item, color, size: width };
		}
		editor.el.style.color = editor.item.color;
		editor.el.style.fontSize = `${editor.item.size * this.scale}px`;
		editor.el.style.lineHeight = String(TEXT_LINE_HEIGHT);
		this.sizeTextEditor();
	}

	private positionTextEditor(): void {
		const editor = this.textEditor;
		if (!editor) return;
		editor.el.style.left = `${(editor.item.x - this.scroll.x) * this.scale}px`;
		editor.el.style.top = `${(editor.item.y - this.scroll.y) * this.scale}px`;
		editor.el.style.fontSize = `${editor.item.size * this.scale}px`;
	}

	private sizeTextEditor(): void {
		const el = this.textEditor?.el;
		if (!el) return;
		const lines = el.value.split("\n");
		el.rows = Math.max(1, lines.length);
		el.style.width = `${Math.max(4, ...lines.map((l) => l.length + 1))}ch`;
	}

	private commitTextEditor(): void {
		const editor = this.textEditor;
		if (!editor) return;
		this.textEditor = null;
		editor.el.remove();
		this.rendered.get(editor.item.id)?.el.classList.remove("is-editing");
		const text = editor.el.value.replace(/\s+$/, "");
		if (editor.existing) {
			if (text === editor.item.text) return;
			this.commit(this.replaceItems(new Map([[editor.item.id, text ? { ...editor.item, text } : null]])));
		} else if (text) {
			this.commit([...this.doc.items, { ...editor.item, text }]);
		}
	}

	// ── Keyboard ──────────────────────────────────────────────────────

	private readonly onKeyDown = (event: KeyboardEvent): void => {
		if (!this.editingOn || this.textEditor) return;
		const mod = event.ctrlKey || event.metaKey;
		const key = event.key.toLowerCase();
		let handled = true;
		if (mod && key === "z") {
			if (event.shiftKey) this.redo();
			else this.undo();
		} else if (mod && key === "y") this.redo();
		else if (mod && key === "d") this.duplicateSelection();
		else if (mod && key === "a") {
			this.setTool("lasso");
			this.setSelection(this.doc.items.map((item) => item.id));
		} else if (!mod && (key === "delete" || key === "backspace")) this.deleteSelection();
		else if (key === "escape") {
			if (this.gesture) this.cancelGesture();
			else if (this.selection.size) this.setSelection([]);
			else this.setEditing(false);
		} else if (!mod && !event.altKey) {
			const shortcuts: Record<string, InkToolId> = { p: "pen", h: "highlighter", e: "eraser", l: "lasso", s: "shape", t: "text", k: "laser" };
			const tool = shortcuts[key];
			if (tool) this.setTool(tool);
			else handled = false;
		} else handled = false;
		if (handled) {
			event.preventDefault();
			event.stopPropagation();
		}
	};

	// ── SVG helpers ───────────────────────────────────────────────────

	private group(parent: Element, cls: string): SVGGElement {
		const g = this.stage.ownerDocument.createElementNS(SVG_NS, "g");
		g.classList.add(cls);
		parent.appendChild(g);
		return g;
	}

	private svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
		const el = this.stage.ownerDocument.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
		for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
		return el;
	}
}
