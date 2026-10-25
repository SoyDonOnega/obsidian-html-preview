import { debounce, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, HTML_EXTENSIONS, mergeSettings, VIEW_TYPE_HTML_PREVIEW, type HtmlPreviewSettings } from "./constants";
import { releaseExtensions, type ViewRegistryLike } from "./extensions";
import { sidecarPathFor } from "./ink/model";
import { HtmlPreviewSettingTab } from "./settings";
import { HtmlPreviewView } from "./view";

interface VaultWithConfig {
	getConfig?: (key: string) => unknown;
}

interface AppWithViewRegistry {
	viewRegistry?: ViewRegistryLike;
}

export default class HtmlPreviewPlugin extends Plugin {
	settings: HtmlPreviewSettings = mergeSettings(DEFAULT_SETTINGS);

	/** Toolbar tweaks (tool, color, size) arrive in bursts; batch the writes. */
	readonly requestSaveSettings = debounce(() => void this.saveSettings(), 800, true);

	async onload(): Promise<void> {
		this.settings = mergeSettings(await this.loadData());

		this.registerView(VIEW_TYPE_HTML_PREVIEW, (leaf: WorkspaceLeaf) => new HtmlPreviewView(leaf, this));
		const registry = (this.app as AppWithViewRegistry).viewRegistry;
		for (const { extension, previous } of releaseExtensions(registry, HTML_EXTENSIONS, VIEW_TYPE_HTML_PREVIEW)) {
			console.info(`HTML Preview: took over .${extension} from view "${previous}"`);
		}
		this.registerExtensions([...HTML_EXTENSIONS], VIEW_TYPE_HTML_PREVIEW);
		this.addSettingTab(new HtmlPreviewSettingTab(this.app, this));
		this.registerInkCommands();
		this.registerSidecarRenames();

		this.maybeNoticeHiddenHtmlFiles();
	}

	onunload(): void {
		this.requestSaveSettings.run();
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

	private registerInkCommands(): void {
		const withView = (id: string, name: string, run: (view: HtmlPreviewView) => void, needsInk = true) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType(HtmlPreviewView);
					if (!view || (needsInk && !view.inkLayer)) return false;
					if (!checking) run(view);
					return true;
				},
			});

		withView("toggle-annotation-mode", "Toggle annotation mode", (view) => view.toggleAnnotating(), false);
		withView("toggle-annotation-visibility", "Show or hide annotations", (view) => view.inkLayer?.toggleVisible());
		withView("undo-annotation", "Undo annotation", (view) => view.inkLayer?.undo());
		withView("redo-annotation", "Redo annotation", (view) => view.inkLayer?.redo());
	}

	/** Keep `page.html.annotations.json` next to its HTML file when the page is renamed or moved. */
	private registerSidecarRenames(): void {
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!(file instanceof TFile) || !(HTML_EXTENSIONS as readonly string[]).includes(file.extension)) return;
				const sidecar = this.app.vault.getAbstractFileByPath(sidecarPathFor(oldPath));
				const target = sidecarPathFor(file.path);
				if (!(sidecar instanceof TFile) || this.app.vault.getAbstractFileByPath(target)) return;
				this.app.fileManager.renameFile(sidecar, target).catch((error: unknown) => {
					console.error("HTML Preview: failed to move annotations", error);
				});
			}),
		);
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
