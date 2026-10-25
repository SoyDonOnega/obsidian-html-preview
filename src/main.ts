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
		this.registerPageCommands();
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

	/** Find and Export to PDF as commands (bindable to a hotkey), and a way back to the preview from Source mode. */
	private registerPageCommands(): void {
		const inPreview = (id: string, name: string, run: (view: HtmlPreviewView) => void) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType(HtmlPreviewView);
					if (!view) return false;
					if (!checking) run(view);
					return true;
				},
			});
		inPreview("find-in-page", "Find in page", (view) => view.openFind());
		inPreview("export-to-pdf", "Export to PDF", (view) => view.printPage());

		const isHtml = (file: unknown): file is TFile => file instanceof TFile && (HTML_EXTENSIONS as readonly string[]).includes(file.extension);
		const openPreview = (leaf: WorkspaceLeaf, file: TFile) =>
			void leaf.setViewState({ type: VIEW_TYPE_HTML_PREVIEW, state: { file: file.path }, active: true });

		this.addCommand({
			id: "open-preview",
			name: "Open as HTML preview",
			checkCallback: (checking) => {
				const leaf = this.app.workspace.getMostRecentLeaf();
				const file = this.app.workspace.getActiveFile();
				if (!leaf || !isHtml(file) || leaf.view.getViewType() === VIEW_TYPE_HTML_PREVIEW) return false;
				if (!checking) openPreview(leaf, file);
				return true;
			},
		});
		// Source mode opens the page in Code Editor; its ⋯ menu then offers the way back.
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file, source, leaf) => {
				if (source !== "more-options" || !leaf || !isHtml(file) || leaf.view.getViewType() === VIEW_TYPE_HTML_PREVIEW) return;
				menu.addItem((item) =>
					item
						.setSection("pane")
						.setTitle("Preview")
						.setIcon("book-open")
						.onClick(() => openPreview(leaf, file)),
				);
			}),
		);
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
