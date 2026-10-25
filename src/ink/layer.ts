import { NOTE_TEXT_COLOR, type InkPresetTool, type InkSettings, type InkToolId } from "../constants";
import { parseBridgeMessage, pingMessage, scrollByMessage } from "./bridge";
import {
	boundsOfPoints,
	boxHandles,
	editModeOf,
	eraseFromStroke,
	isEditableShape,
	itemBounds,
	itemHit,
	moveVertex,
	polylinePath,
	resizeBounds,
	resizeStroke,
	scaleText,
	simplifyIndices,
	strokeOutlinePath,
	NOTE_PADDING,
	TEXT_LINE_HEIGHT,
	textBounds,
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
import { recognizeShape, straightenStroke } from "./shapes";
import { InkToolbar, presetFor } from "./toolbar";

const SVG_NS = "http://www.w3.org/2000/svg";
/** Screen pixels: selection frame padding, handle radius, pick tolerance, and how far a tap may drift. */
const SELECTION_PAD_PX = 6;
const HANDLE_PX = 7;
const PICK_PX = 6;
const TAP_PX = 3;
/** Pen and highlighter strokes shorter than this on screen are never straightened (handwriting). */
const STRAIGHTEN_MIN_PX = 40;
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

/** What dragging a selected shape or text box does. */
type Edit =
	| { kind: "move" }
	| { kind: "box"; handle: number; from: Bounds; frame: Bounds; inset: number }
	| { kind: "vertex"; index: number }
	| { kind: "font"; origin: [number, number]; startDistance: number };

type Gesture =
	| { kind: "draw"; pointerId: number; tool: "pen" | "highlighter" | "shape" | "laser"; points: number[]; el: SVGPathElement }
	| { kind: "erase"; pointerId: number; last: [number, number]; changed: boolean }
	| { kind: "edit"; pointerId: number; item: InkItem; preview: InkItem; edit: Edit; start: [number, number]; moved: boolean; editTextOnTap: boolean }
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
	/** The one shape or text box being edited. */
	private selected: string | null = null;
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
			selectColor: (index) => this.updatePreset((p) => (p.color = index), "color"),
			editColor: (index, color) =>
				this.updatePreset((p) => {
					p.colors[index] = color;
					p.color = index;
				}, "color"),
			selectWidth: (index) => this.updatePreset((p) => (p.width = index), "width"),
			toggle: (option) => {
				const s = this.host.settings();
				s[option] = !s[option];
				this.host.saveSettings();
				this.refreshToolbar();
			},
			undo: () => this.undo(),
			redo: () => this.redo(),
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
			this.select(null);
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
		if (on) this.refitNotes();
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
		this.select(null);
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
		this.refitNotes();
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
		this.select(null);
		this.host.settings().tool = tool;
		this.host.saveSettings();
		this.hideEraserCursor();
		this.refreshCursor();
		this.refreshToolbar();
	}

	private updatePreset(change: (preset: InkSettings["tools"]["pen"]) => void, what: "color" | "width"): void {
		const preset = presetFor(this.tool);
		if (!preset) return;
		change(this.host.settings().tools[preset]);
		this.host.saveSettings();
		if (this.textEditor && preset === "text") this.styleTextEditor();
		this.applyPresetToSelection(preset, what);
		this.refreshToolbar();
	}

	/** A color or size tapped while a shape or text box is selected restyles that item. */
	private applyPresetToSelection(tool: InkPresetTool, what: "color" | "width"): void {
		const item = this.selectedItem();
		if (!item || !(tool === "shape" ? isEditableShape(item) : tool === "text" && item.type === "text")) return;
		const { color, width } = this.current(tool);
		let next: InkItem;
		if (item.type === "text") next = what === "color" ? { ...item, color: NOTE_TEXT_COLOR, fill: color } : { ...item, size: width };
		else next = what === "color" ? { ...item, color } : { ...item, width };
		this.commit(this.replaceItems(new Map([[item.id, next]])));
	}

	private current(tool: InkPresetTool): { color: string; width: number } {
		const preset = this.host.settings().tools[tool];
		return { color: preset.colors[preset.color] ?? "#000000", width: preset.widths[preset.width] ?? 2 };
	}

	private refreshToolbar(): void {
		this.toolbar.update({
			settings: this.host.settings(),
			canUndo: this.history.canUndo,
			canRedo: this.history.canRedo,
			hasSelection: this.selected !== null,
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
		this.select(items.some((item) => item.id === this.selected) ? this.selected : null);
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
				entry.el.classList.toggle("is-selected", this.selected === item.id);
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
			if (!item.fill) return text;
			const note = this.svgEl("g", {});
			note.classList.add("html-preview-ink-note");
			note.appendChild(this.svgEl("rect", { fill: item.fill, rx: item.size * 0.25 }));
			note.appendChild(text);
			// Measure the text in place; renderItems() moves the note to its slot.
			this.inkGroup.appendChild(note);
			this.fitNote(note, item);
			return note;
		}
		return this.strokeElement(item);
	}

	/** Notes created while the layer was hidden or detached were sized from an estimate; measure them now. */
	private refitNotes(): void {
		for (const { item, el } of this.rendered.values()) if (item.type === "text" && item.fill) this.fitNote(el as SVGGElement, item);
	}

	/** Size a sticky note's background to its rendered text (estimated while the layer is hidden). */
	private fitNote(note: SVGGElement, item: TextItem): void {
		const rect = note.querySelector("rect");
		const text = note.querySelector("text");
		if (!rect || !text) return;
		const pad = item.size * NOTE_PADDING;
		let b = textBounds(item);
		try {
			const box = text.getBBox();
			if (box.width > 0) b = { minX: box.x - pad, minY: Math.min(item.y, box.y) - pad, maxX: box.x + box.width + pad, maxY: box.y + box.height + pad };
		} catch {
			// Not rendered (hidden layer); keep the estimate.
		}
		rect.setAttribute("x", String(b.minX));
		rect.setAttribute("y", String(b.minY));
		rect.setAttribute("width", String(b.maxX - b.minX));
		rect.setAttribute("height", String(b.maxY - b.minY));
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

	private selectedItem(): InkItem | null {
		return this.selected === null ? null : (this.doc.items.find((item) => item.id === this.selected) ?? null);
	}

	/** Dashed frame around an item: the stroke's points padded by half its width, or the rendered text box. */
	private selectionFrame(item: InkItem): Bounds {
		const pad = SELECTION_PAD_PX / this.scale;
		const b = item.type === "text" ? this.boundsOf(item) : boundsOfPoints(item.points);
		const inset = pad + (item.type === "stroke" ? item.width / 2 : 0);
		return { minX: b.minX - inset, minY: b.minY - inset, maxX: b.maxX + inset, maxY: b.maxY + inset };
	}

	/** Grab points of a selected item and what dragging each one does. */
	private editHandles(item: InkItem): { at: [number, number]; edit: Edit }[] {
		const frame = this.selectionFrame(item);
		switch (editModeOf(item)) {
			case "text": {
				const origin: [number, number] = [frame.minX, frame.minY];
				const startDistance = Math.max(1, Math.hypot(frame.maxX - frame.minX, frame.maxY - frame.minY));
				return [{ at: [frame.maxX, frame.maxY], edit: { kind: "font", origin, startDistance } }];
			}
			case "vertices": {
				const p = (item as StrokeItem).points;
				const out: { at: [number, number]; edit: Edit }[] = [];
				for (let i = 0; i + 2 < p.length; i += 3) out.push({ at: [p[i]!, p[i + 1]!], edit: { kind: "vertex", index: i / 3 } });
				return out;
			}
			case "box": {
				const stroke = item as StrokeItem;
				const inset = SELECTION_PAD_PX / this.scale + stroke.width / 2;
				const from = boundsOfPoints(stroke.points);
				return boxHandles(frame).map((at, handle) => ({ at, edit: { kind: "box", handle, from, frame, inset } }));
			}
		}
	}

	private renderSelection(): void {
		for (const el of Array.from(this.overlayGroup.querySelectorAll(".html-preview-ink-selection"))) el.remove();
		const g = this.gesture;
		const item = g?.kind === "edit" ? g.preview : this.selectedItem();
		if (!item) return;
		const f = this.selectionFrame(item);
		const group = this.group(this.overlayGroup, "html-preview-ink-selection");
		group.appendChild(
			this.svgEl("rect", {
				x: f.minX,
				y: f.minY,
				width: f.maxX - f.minX,
				height: f.maxY - f.minY,
				"stroke-width": 1.5 / this.scale,
				"stroke-dasharray": `${6 / this.scale} ${4 / this.scale}`,
			}),
		);
		for (const { at, edit } of this.editHandles(item)) {
			const handle = this.svgEl("circle", { cx: at[0], cy: at[1], r: HANDLE_PX / this.scale, "stroke-width": 1.5 / this.scale });
			handle.classList.add("html-preview-ink-handle");
			if (edit.kind === "vertex") handle.classList.add("is-vertex");
			group.appendChild(handle);
		}
	}

	private select(id: string | null): void {
		this.selected = id;
		for (const [itemId, entry] of this.rendered) entry.el.classList.toggle("is-selected", itemId === id);
		this.renderSelection();
		this.refreshToolbar();
	}

	/** Show an edit in progress by swapping the item's element; the document changes only on release. */
	private showPreview(item: InkItem): void {
		const entry = this.rendered.get(item.id);
		if (!entry) return;
		const el = this.createItemElement(item);
		el.classList.add("is-selected");
		entry.el.replaceWith(el);
		entry.el = el;
	}

	private dropPreview(id: string): void {
		this.rendered.get(id)?.el.remove();
		this.rendered.delete(id);
		this.renderItems();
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
			case "laser":
				this.startDraw(event, tool, point);
				break;
			case "shape":
				if (!this.startEdit(event, point, isEditableShape)) {
					this.select(null);
					this.startDraw(event, tool, point);
				}
				break;
			case "eraser":
				this.gesture = { kind: "erase", pointerId: event.pointerId, last: point, changed: false };
				this.eraseAt(point, point);
				this.showEraserCursor(point);
				break;
			case "text":
				if (closingText || this.startEdit(event, point, (item) => item.type === "text")) break;
				this.select(null);
				this.openTextEditorAt(point);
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
			case "edit": {
				const [x, y] = this.toDoc(event);
				if (!g.moved && Math.hypot(x - g.start[0], y - g.start[1]) * this.scale < TAP_PX) break;
				g.moved = true;
				g.preview = this.applyEdit(g, x, y);
				this.showPreview(g.preview);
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
			case "edit":
				if (g.moved) this.commit(this.replaceItems(new Map([[g.item.id, g.preview]])));
				else if (g.editTextOnTap && g.item.type === "text") this.openTextEditor(g.item);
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
			g.el.remove();
		} else if (g.kind === "edit") {
			if (g.moved) this.dropPreview(g.item.id);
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
		this.gesture = { kind: "draw", pointerId: event.pointerId, tool, points: [point[0], point[1], this.pressureOf(event)], el };
		this.updateLiveStroke(this.gesture);
	}

	private extendDraw(g: Extract<Gesture, { kind: "draw" }>, event: PointerEvent): void {
		const [x, y] = this.toDoc(event);
		const n = g.points.length;
		if (g.tool === "highlighter" && (this.host.settings().straightHighlighter || event.shiftKey)) {
			g.points.splice(3, g.points.length - 3, x, y, 0.5);
			return;
		}
		// Raw samples (the outline is smoothed when drawn), so shape recognition sees real corners.
		if (Math.hypot(x - g.points[n - 3]!, y - g.points[n - 2]!) < 0.75 / this.scale) return;
		g.points.push(x, y, this.pressureOf(event));
	}

	/** Color and size come from the tool's preset. */
	private styleOf(g: Extract<Gesture, { kind: "draw" }>): Pick<StrokeItem, "tool" | "color" | "width"> {
		if (g.tool === "laser") return { tool: "shape", color: LASER_COLOR, width: 4 / this.scale };
		const { color, width } = this.current(g.tool);
		return { tool: g.tool, color, width };
	}

	private updateLiveStroke(g: Extract<Gesture, { kind: "draw" }>): void {
		this.strokeElement({ ...this.styleOf(g), points: g.points }, g.el);
	}

	private finishDraw(g: Extract<Gesture, { kind: "draw" }>): void {
		if (g.tool === "laser") {
			const el = g.el;
			el.classList.add("is-fading");
			this.win.setTimeout(() => el.remove(), LASER_FADE_MS);
			return;
		}
		g.el.remove();

		const style = this.styleOf(g);
		let points = g.points;
		const shape = g.tool === "shape" ? recognizeShape(points) : null;
		if (shape) points = shape.points;
		else if (g.tool === "shape") points = simplifyIndices(points, 1 / this.scale).flatMap((i) => [points[i * 3]!, points[i * 3 + 1]!, 0.5]);
		else points = straightenStroke(points, STRAIGHTEN_MIN_PX / this.scale) ?? points;
		// A tap is a dot for the pen, but nothing for line-based tools.
		if (points.length === 3 && g.tool !== "pen") return;
		const item: StrokeItem = { type: "stroke", id: newItemId(), tool: style.tool, color: style.color, width: style.width, points };
		if (shape?.closed) item.closed = true;
		if (shape) item.shape = shape.kind;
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
				// Only ink under the eraser goes; text boxes are deleted from the Text tool.
				const erasable = item.type === "stroke" && (!settings.eraseHighlighterOnly || item.tool === "highlighter");
				const pieces = erasable ? eraseFromStroke(item, x, y, radius, newItemId) : null;
				if (!pieces) {
					next.push(item);
					continue;
				}
				changed = true;
				next.push(...pieces);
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

	// ── Editing shapes & text boxes ───────────────────────────────────

	/**
	 * Pick up an item the active tool can edit: a handle or the inside of the
	 * current selection, else the topmost item under the pointer. Returns false
	 * when nothing was picked, so the tool draws or places a new item instead.
	 */
	private startEdit(event: PointerEvent, point: [number, number], pickable: (item: InkItem) => boolean): boolean {
		const begin = (item: InkItem, edit: Edit, editTextOnTap: boolean) => {
			this.gesture = { kind: "edit", pointerId: event.pointerId, item, preview: item, edit, start: point, moved: false, editTextOnTap };
		};
		const current = this.selectedItem();
		if (current && pickable(current)) {
			const reach = (HANDLE_PX + 3) / this.scale;
			const handle = this.editHandles(current).find((h) => Math.hypot(point[0] - h.at[0], point[1] - h.at[1]) <= reach);
			if (handle) {
				begin(current, handle.edit, false);
				return true;
			}
			const f = this.selectionFrame(current);
			if (point[0] >= f.minX && point[0] <= f.maxX && point[1] >= f.minY && point[1] <= f.maxY) {
				// A second tap on a selected text box edits its text.
				begin(current, { kind: "move" }, current.type === "text");
				return true;
			}
		}
		const hit = [...this.doc.items].reverse().find((item) => pickable(item) && this.picks(item, point));
		if (!hit) return false;
		this.select(hit.id);
		begin(hit, { kind: "move" }, false);
		return true;
	}

	private picks(item: InkItem, [x, y]: [number, number]): boolean {
		if (item.type === "stroke") return itemHit(item, x, y, PICK_PX / this.scale);
		const b = this.boundsOf(item);
		return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
	}

	private applyEdit(g: Extract<Gesture, { kind: "edit" }>, x: number, y: number): InkItem {
		const { item, edit } = g;
		switch (edit.kind) {
			case "move":
				return translateItem(item, x - g.start[0], y - g.start[1]);
			case "box": {
				if (item.type !== "stroke") return item;
				const f = resizeBounds(edit.frame, edit.handle, x, y, edit.inset * 2 + 2);
				const to = { minX: f.minX + edit.inset, minY: f.minY + edit.inset, maxX: f.maxX - edit.inset, maxY: f.maxY - edit.inset };
				return resizeStroke(item, edit.from, to);
			}
			case "vertex":
				return item.type === "stroke" ? moveVertex(item, edit.index, x, y) : item;
			case "font": {
				if (item.type !== "text") return item;
				const [ox, oy] = edit.origin;
				return scaleText(item, Math.max(0.1, Math.hypot(x - ox, y - oy) / edit.startDistance));
			}
		}
	}

	private deleteSelection(): void {
		if (this.selected === null) return;
		this.commit(this.doc.items.filter((item) => item.id !== this.selected));
	}

	// ── Text boxes ────────────────────────────────────────────────────

	private openTextEditorAt(point: [number, number]): void {
		const { color, width } = this.current("text");
		const item: TextItem = { type: "text", id: newItemId(), x: point[0], y: point[1] - width / 2, text: "", color: NOTE_TEXT_COLOR, size: width, fill: color };
		this.openTextEditor(item, false);
	}

	/** Edit a text box in place: the editor sits exactly over the text, at the page's scale. */
	private openTextEditor(item: TextItem, existing = true): void {
		this.select(null);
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
		this.textEditor = { el, item, existing };
		if (existing) this.rendered.get(item.id)?.el.classList.add("is-editing");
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
			editor.item = { ...editor.item, fill: color, size: width };
		}
		editor.el.style.color = editor.item.color;
		// A note is typed on its own color, so it already looks like the finished note.
		editor.el.toggleClass("is-note", !!editor.item.fill);
		if (editor.item.fill) editor.el.style.backgroundColor = editor.item.fill;
		else editor.el.style.removeProperty("background-color");
		editor.el.style.lineHeight = String(TEXT_LINE_HEIGHT);
		this.positionTextEditor();
	}

	/** Screen-pixel margin of a note being typed, matching the rendered note's padding. */
	private textEditorPad(): number {
		const item = this.textEditor?.item;
		return item?.fill ? item.size * NOTE_PADDING * this.scale : 0;
	}

	private positionTextEditor(): void {
		const editor = this.textEditor;
		if (!editor) return;
		const pad = this.textEditorPad();
		editor.el.style.left = `${(editor.item.x - this.scroll.x) * this.scale - pad}px`;
		editor.el.style.top = `${(editor.item.y - this.scroll.y) * this.scale - pad}px`;
		editor.el.style.padding = `${pad}px`;
		editor.el.style.borderRadius = `${editor.item.size * 0.25 * this.scale}px`;
		editor.el.style.fontSize = `${editor.item.size * this.scale}px`;
		this.sizeTextEditor();
	}

	private sizeTextEditor(): void {
		const el = this.textEditor?.el;
		if (!el) return;
		const lines = el.value.split("\n");
		el.rows = Math.max(1, lines.length);
		el.style.width = `calc(${Math.max(4, ...lines.map((l) => l.length + 1))}ch + ${2 * this.textEditorPad()}px)`;
	}

	private commitTextEditor(): void {
		const editor = this.textEditor;
		if (!editor) return;
		this.textEditor = null;
		editor.el.remove();
		this.rendered.get(editor.item.id)?.el.classList.remove("is-editing");
		const text = editor.el.value.replace(/\s+$/, "");
		if (editor.existing) {
			if (text !== editor.item.text) this.commit(this.replaceItems(new Map([[editor.item.id, text ? { ...editor.item, text } : null]])));
		} else if (text) {
			this.commit([...this.doc.items, { ...editor.item, text }]);
		}
		// The finished box stays selected: drag it, resize it, restyle it, or tap it again to keep typing.
		if (text) this.select(editor.item.id);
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
		else if (!mod && (key === "delete" || key === "backspace")) this.deleteSelection();
		else if (key === "escape") {
			if (this.gesture) this.cancelGesture();
			else if (this.selected !== null) this.select(null);
			else this.setEditing(false);
		} else if (!mod && !event.altKey) {
			const shortcuts: Record<string, InkToolId> = { p: "pen", h: "highlighter", e: "eraser", s: "shape", t: "text", k: "laser" };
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
