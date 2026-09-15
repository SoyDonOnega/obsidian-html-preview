export const VIEW_TYPE_HTML_PREVIEW = "html-preview";
export const HTML_EXTENSIONS = ["html", "htm"] as const;

export const MAX_ASSET_BYTES = 16 * 1024 * 1024;

export const DEFAULT_SETTINGS: HtmlPreviewSettings = {
	allowScripts: true,
	allowVaultAssets: true,
};

export interface HtmlPreviewSettings {
	/** Run inline/vault scripts inside the iframe. Never implies same-origin access. */
	allowScripts: boolean;
	/**
	 * Rewrite relative resource URLs to blob: URLs loaded from the vault.
	 * Does not enable iframe allow-same-origin and does not allow remote http(s) assets.
	 */
	allowVaultAssets: boolean;
}
