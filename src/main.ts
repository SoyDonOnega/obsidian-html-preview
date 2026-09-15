import { Notice, Plugin, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, HTML_EXTENSIONS, VIEW_TYPE_HTML_PREVIEW, type HtmlPreviewSettings } from "./constants";
import { HtmlPreviewSettingTab } from "./settings";
import { HtmlPreviewView } from "./view";

interface VaultWithConfig {
	getConfig?: (key: string) => unknown;
}

export default class HtmlPreviewPlugin extends Plugin {
	settings: HtmlPreviewSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());

		this.registerView(VIEW_TYPE_HTML_PREVIEW, (leaf: WorkspaceLeaf) => new HtmlPreviewView(leaf, this));
		this.registerExtensions([...HTML_EXTENSIONS], VIEW_TYPE_HTML_PREVIEW);
		this.addSettingTab(new HtmlPreviewSettingTab(this.app, this));

		this.maybeNoticeHiddenHtmlFiles();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async refreshOpenPreviews(): Promise<void> {
		const refreshes: Promise<void>[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof HtmlPreviewView) {
				refreshes.push(leaf.view.reload());
			}
		});
		await Promise.all(refreshes);
	}

	private maybeNoticeHiddenHtmlFiles(): void {
		const showUnsupported = (this.app.vault as VaultWithConfig).getConfig?.("showUnsupportedFiles");
		if (showUnsupported === false) {
			new Notice(
				"HTML Preview: enable “Detect all file extensions” in Settings → Files & Links so .html / .htm files appear in the file explorer.",
				8000,
			);
		}
	}
}
