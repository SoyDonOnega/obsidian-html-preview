export const VIEW_TYPE_HTML_PREVIEW = "html-preview";
export const HTML_EXTENSIONS = ["html", "htm"] as const;

export const MAX_ASSET_BYTES = 16 * 1024 * 1024;

export type InkPresetTool = "pen" | "highlighter" | "shape" | "text" | "eraser";
export type InkToolId = InkPresetTool | "lasso" | "laser";
export type EraserMode = "stroke" | "partial";

/** GoodNotes-style favorites: three colors and three sizes per tool. */
export interface InkToolPreset {
	colors: string[];
	color: number;
	/** Stroke widths in CSS px; font sizes for the text tool; radius for the eraser. */
	widths: number[];
	width: number;
}

export interface InkSettings {
	/** Show the annotation layer and its toolbar action. */
	enabled: boolean;
	/** Only a stylus draws; touch scrolls (GoodNotes "Stylus mode"). */
	stylusOnly: boolean;
	/** Pausing at the end of a pen stroke snaps it into a shape. */
	drawAndHold: boolean;
	/** Highlighter always draws straight lines. */
	straightHighlighter: boolean;
	eraserMode: EraserMode;
	eraseHighlighterOnly: boolean;
	tool: InkToolId;
	tools: Record<InkPresetTool, InkToolPreset>;
}

export interface HtmlPreviewSettings {
	/** Run inline/vault scripts inside the iframe. Never implies same-origin access. */
	allowScripts: boolean;
	/**
	 * Rewrite relative resource URLs to blob: URLs loaded from the vault.
	 * Does not enable iframe allow-same-origin and does not allow remote http(s) assets.
	 */
	allowVaultAssets: boolean;
	ink: InkSettings;
}

const INK_COLORS = ["#1f1f1f", "#1d4ed8", "#dc2626"];

export const DEFAULT_INK_SETTINGS: InkSettings = {
	enabled: true,
	stylusOnly: false,
	drawAndHold: true,
	straightHighlighter: false,
	eraserMode: "stroke",
	eraseHighlighterOnly: false,
	tool: "pen",
	tools: {
		pen: { colors: INK_COLORS, color: 0, widths: [1.5, 2.5, 4], width: 1 },
		highlighter: { colors: ["#facc15", "#4ade80", "#f472b6"], color: 0, widths: [10, 16, 24], width: 1 },
		shape: { colors: INK_COLORS, color: 1, widths: [1.5, 2.5, 4], width: 1 },
		text: { colors: INK_COLORS, color: 0, widths: [14, 18, 24], width: 1 },
		eraser: { colors: [], color: 0, widths: [6, 14, 28], width: 1 },
	},
};

export const DEFAULT_SETTINGS: HtmlPreviewSettings = {
	allowScripts: true,
	allowVaultAssets: true,
	ink: DEFAULT_INK_SETTINGS,
};

const INK_TOOL_IDS: InkToolId[] = ["pen", "highlighter", "shape", "text", "eraser", "lasso", "laser"];
const COLOR = /^#[0-9a-f]{6}$/i;

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function mergePreset(raw: unknown, fallback: InkToolPreset): InkToolPreset {
	const data = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof InkToolPreset, unknown>>;
	const colors = fallback.colors.map((c, i) => {
		const v = Array.isArray(data.colors) ? data.colors[i] : undefined;
		return typeof v === "string" && COLOR.test(v) ? v.toLowerCase() : c;
	});
	const widths = fallback.widths.map((w, i) => {
		const v = Array.isArray(data.widths) ? data.widths[i] : undefined;
		return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 200 ? v : w;
	});
	const index = (v: unknown, size: number, d: number) =>
		typeof v === "number" && Number.isInteger(v) && v >= 0 && v < size ? v : d;
	return {
		colors,
		color: index(data.color, Math.max(1, colors.length), fallback.color),
		widths,
		width: index(data.width, widths.length, fallback.width),
	};
}

/** Merge persisted data over defaults, dropping anything malformed. */
export function mergeSettings(raw: unknown): HtmlPreviewSettings {
	const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const ink = (data.ink && typeof data.ink === "object" ? data.ink : {}) as Record<string, unknown>;
	const tools = (ink.tools && typeof ink.tools === "object" ? ink.tools : {}) as Record<string, unknown>;
	const d = DEFAULT_INK_SETTINGS;
	return {
		allowScripts: bool(data.allowScripts, DEFAULT_SETTINGS.allowScripts),
		allowVaultAssets: bool(data.allowVaultAssets, DEFAULT_SETTINGS.allowVaultAssets),
		ink: {
			enabled: bool(ink.enabled, d.enabled),
			stylusOnly: bool(ink.stylusOnly, d.stylusOnly),
			drawAndHold: bool(ink.drawAndHold, d.drawAndHold),
			straightHighlighter: bool(ink.straightHighlighter, d.straightHighlighter),
			eraserMode: ink.eraserMode === "partial" ? "partial" : "stroke",
			eraseHighlighterOnly: bool(ink.eraseHighlighterOnly, d.eraseHighlighterOnly),
			tool: INK_TOOL_IDS.includes(ink.tool as InkToolId) ? (ink.tool as InkToolId) : d.tool,
			tools: {
				pen: mergePreset(tools.pen, d.tools.pen),
				highlighter: mergePreset(tools.highlighter, d.tools.highlighter),
				shape: mergePreset(tools.shape, d.tools.shape),
				text: mergePreset(tools.text, d.tools.text),
				eraser: mergePreset(tools.eraser, d.tools.eraser),
			},
		},
	};
}
