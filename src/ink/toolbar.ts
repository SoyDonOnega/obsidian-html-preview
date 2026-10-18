import { setIcon, setTooltip } from "obsidian";
import type { InkPresetTool, InkSettings, InkToolId } from "../constants";

export interface ToolbarState {
	settings: InkSettings;
	canUndo: boolean;
	canRedo: boolean;
	hasSelection: boolean;
}

export interface ToolbarActions {
	selectTool(tool: InkToolId): void;
	selectColor(index: number): void;
	editColor(index: number, color: string): void;
	selectWidth(index: number): void;
	toggle(option: "drawAndHold" | "straightHighlighter" | "eraseHighlighterOnly" | "partialEraser"): void;
	undo(): void;
	redo(): void;
	recolorSelection(color: string): void;
	duplicateSelection(): void;
	deleteSelection(): void;
	clearAll(): void;
	done(): void;
}

const TOOLS: { id: InkToolId; icon: string; label: string; key: string }[] = [
	{ id: "pen", icon: "pen", label: "Pen", key: "P" },
	{ id: "highlighter", icon: "highlighter", label: "Highlighter", key: "H" },
	{ id: "eraser", icon: "eraser", label: "Eraser", key: "E" },
	{ id: "lasso", icon: "lasso-select", label: "Lasso", key: "L" },
	{ id: "shape", icon: "shapes", label: "Shape", key: "S" },
	{ id: "text", icon: "type", label: "Text", key: "T" },
	{ id: "laser", icon: "zap", label: "Laser pointer", key: "K" },
];

export function presetFor(tool: InkToolId): InkPresetTool | null {
	return tool === "lasso" || tool === "laser" ? null : tool;
}

/**
 * GoodNotes-like toolbar: tools, then the active tool's three favorite colors
 * and sizes, then contextual options. Tapping the active color edits it.
 */
export class InkToolbar {
	readonly el: HTMLElement;
	private readonly toolButtons = new Map<InkToolId, HTMLButtonElement>();
	private readonly presetsEl: HTMLElement;
	private readonly optionsEl: HTMLElement;
	private readonly undoButton: HTMLButtonElement;
	private readonly redoButton: HTMLButtonElement;
	private clearArmedUntil = 0;

	constructor(
		parent: HTMLElement,
		private readonly actions: ToolbarActions,
	) {
		this.el = parent.createDiv({ cls: "html-preview-ink-toolbar" });
		this.el.setAttribute("role", "toolbar");
		this.el.setAttribute("aria-label", "Annotation tools");
		// Keep pointer input on the toolbar from reaching the canvas below.
		this.el.addEventListener("pointerdown", (e) => e.stopPropagation());

		const tools = this.el.createDiv({ cls: "html-preview-ink-group" });
		for (const tool of TOOLS) {
			const button = this.button(tools, tool.icon, `${tool.label} (${tool.key})`, () => actions.selectTool(tool.id));
			this.toolButtons.set(tool.id, button);
		}
		this.presetsEl = this.el.createDiv({ cls: "html-preview-ink-group" });
		this.optionsEl = this.el.createDiv({ cls: "html-preview-ink-group" });

		const history = this.el.createDiv({ cls: "html-preview-ink-group" });
		this.undoButton = this.button(history, "undo-2", "Undo", () => actions.undo());
		this.redoButton = this.button(history, "redo-2", "Redo", () => actions.redo());
		this.button(history, "check", "Done", () => actions.done()).addClass("html-preview-ink-done");
	}

	update(state: ToolbarState): void {
		const { settings } = state;
		for (const [id, button] of this.toolButtons) this.setPressed(button, id === settings.tool);
		this.undoButton.disabled = !state.canUndo;
		this.redoButton.disabled = !state.canRedo;
		this.renderPresets(settings);
		this.renderOptions(state);
	}

	private renderPresets(settings: InkSettings): void {
		this.presetsEl.empty();
		const presetTool = presetFor(settings.tool);
		this.presetsEl.toggleClass("is-hidden", !presetTool);
		if (!presetTool) return;
		const preset = settings.tools[presetTool];

		preset.colors.forEach((color, index) => {
			const active = index === preset.color;
			const swatch = this.button(this.presetsEl, null, active ? "Edit color" : "Color", () => {
				if (active) picker.click();
				else this.actions.selectColor(index);
			});
			swatch.addClass("html-preview-ink-swatch");
			swatch.style.setProperty("--ink-swatch", color);
			this.setPressed(swatch, active);
			const picker = swatch.createEl("input", { type: "color", cls: "html-preview-ink-picker" });
			picker.value = color;
			picker.tabIndex = -1;
			picker.addEventListener("click", (e) => e.stopPropagation());
			picker.addEventListener("change", () => this.actions.editColor(index, picker.value));
		});

		const maxWidth = Math.max(...preset.widths);
		preset.widths.forEach((width, index) => {
			const label = presetTool === "text" ? `${width}px text` : `${width}px`;
			const button = this.button(this.presetsEl, null, label, () => this.actions.selectWidth(index));
			button.addClass("html-preview-ink-size");
			const dot = button.createSpan({ cls: "html-preview-ink-size-dot" });
			const px = 4 + (10 * width) / maxWidth;
			dot.style.width = dot.style.height = `${px}px`;
			this.setPressed(button, index === preset.width);
		});
	}

	private renderOptions(state: ToolbarState): void {
		this.optionsEl.empty();
		const { settings } = state;
		const toggle = (icon: string, label: string, on: boolean, option: Parameters<ToolbarActions["toggle"]>[0]) =>
			this.setPressed(
				this.button(this.optionsEl, icon, label, () => this.actions.toggle(option)),
				on,
			);

		switch (settings.tool) {
			case "pen":
				toggle("timer", "Draw and hold to snap shapes", settings.drawAndHold, "drawAndHold");
				break;
			case "highlighter":
				toggle("minus", "Draw straight lines (or hold Shift)", settings.straightHighlighter, "straightHighlighter");
				break;
			case "eraser": {
				toggle("scissors", "Precision eraser (erase part of a stroke)", settings.eraserMode === "partial", "partialEraser");
				toggle("highlighter", "Erase highlighter only", settings.eraseHighlighterOnly, "eraseHighlighterOnly");
				const clear = this.button(this.optionsEl, "trash-2", "Clear all annotations", () => {
					if (Date.now() < this.clearArmedUntil) {
						this.clearArmedUntil = 0;
						this.actions.clearAll();
					} else {
						this.clearArmedUntil = Date.now() + 3000;
						clear.addClass("is-armed");
						setTooltip(clear, "Click again to clear every annotation");
						window.setTimeout(() => clear.removeClass("is-armed"), 3000);
					}
				});
				break;
			}
			case "lasso": {
				if (!state.hasSelection) break;
				const color = this.button(this.optionsEl, "palette", "Recolor selection", () => picker.click());
				const picker = color.createEl("input", { type: "color", cls: "html-preview-ink-picker" });
				picker.value = settings.tools.pen.colors[settings.tools.pen.color] ?? "#000000";
				picker.tabIndex = -1;
				picker.addEventListener("click", (e) => e.stopPropagation());
				picker.addEventListener("change", () => this.actions.recolorSelection(picker.value));
				this.button(this.optionsEl, "copy", "Duplicate selection", () => this.actions.duplicateSelection());
				this.button(this.optionsEl, "trash-2", "Delete selection", () => this.actions.deleteSelection());
				break;
			}
		}
		this.optionsEl.toggleClass("is-hidden", this.optionsEl.childElementCount === 0);
	}

	private button(parent: HTMLElement, icon: string | null, label: string, onClick: () => void): HTMLButtonElement {
		const button = parent.createEl("button", { cls: "clickable-icon html-preview-ink-button" });
		button.type = "button";
		button.setAttribute("aria-label", label);
		setTooltip(button, label, { placement: "bottom" });
		if (icon) {
			setIcon(button, icon);
			// Older Obsidian builds may lack an icon; fall back to its initial.
			if (button.childElementCount === 0) button.setText(label.charAt(0));
		}
		button.addEventListener("click", (e) => {
			e.preventDefault();
			onClick();
		});
		return button;
	}

	private setPressed(button: HTMLButtonElement, on: boolean): void {
		button.toggleClass("is-active", on);
		button.setAttribute("aria-pressed", String(on));
	}
}
