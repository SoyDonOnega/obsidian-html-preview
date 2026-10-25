import { App, FileView, Menu, Modal, Notice, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { vaultAssetLoader, MemoryBlobStore } from "./assets";
import { HTML_EXTENSIONS, VIEW_TYPE_HTML_PREVIEW, type HtmlPreviewSettings } from "./constants";
import { InkLayer } from "./ink/layer";
import { sidecarPathFor } from "./ink/model";
import { preparePreviewHtml } from "./rewrite";
import { mountSandboxedHtml, type MountedPreview } from "./sandbox";
import type HtmlPreviewPlugin from "./main";

export class HtmlPreviewView extends FileView {
	navigation = true;
	private mounted: MountedPreview | null = null;
	private blobs: MemoryBlobStore | null = null;
	private ink: InkLayer | null = null;
	private renderGeneration = 0;
	private readonly annotateAction: HTMLElement;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: HtmlPreviewPlugin,
	) {
		super(leaf);
		this.annotateAction = this.addAction("pencil", "Annotate", () => this.toggleAnnotating());
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile) || !this.file) return;
				if (file.path === this.file.path) void this.reload();
				else if (file.path === sidecarPathFor(this.file.path)) void this.syncInkFromDisk(file);
			}),
		);
	}

	getViewType(): string {
		return VIEW_TYPE_HTML_PREVIEW;
	}

	getDisplayText(): string {
		return this.file?.basename ?? "HTML Preview";
	}

	getIcon(): string {
		return "file-code";
	}

	canAcceptExtension(extension: string): boolean {
		return (HTML_EXTENSIONS as readonly string[]).includes(extension);
	}

	async onClose(): Promise<void> {
		await this.ink?.flush();
		this.teardown();
	}

	onPaneMenu(menu: Menu, source: string): void {
		super.onPaneMenu(menu, source);
		const file = this.file;
		if (!file) return;
		menu.addItem((item) =>
			item
				.setSection("danger")
				.setTitle("Delete file")
				.setIcon("trash-2")
				.setWarning(true)
				.onClick(() => this.confirmDelete(file)),
		);
	}

	/** Delete the page and its annotations together, so no orphan sidecar is left behind. */
	private confirmDelete(file: TFile): void {
		const sidecar = this.app.vault.getAbstractFileByPath(sidecarPathFor(file.path));
		const annotations = sidecar instanceof TFile ? sidecar : null;
		new ConfirmDeleteModal(this.app, file, annotations !== null, async () => {
			try {
				// Write pending ink and drop the layer first, so nothing recreates the sidecar afterwards.
				await this.ink?.flush();
				this.teardown();
				// Sidecar first: trashing the page is a rename that would otherwise drag the sidecar along.
				if (annotations) await this.app.fileManager.trashFile(annotations);
				await this.app.fileManager.trashFile(file);
			} catch (error) {
				new Notice(`HTML Preview: could not delete ${file.path}.`);
				console.error("HTML Preview: failed to delete file", error);
				void this.reload();
			}
		}).open();
	}

	async onLoadFile(file: TFile): Promise<void> {
		await this.renderFile(file);
	}

	async onUnloadFile(_file: TFile): Promise<void> {
		this.renderGeneration++;
		await this.ink?.flush();
		this.teardown();
	}

	async reload(): Promise<void> {
		if (this.file) await this.renderFile(this.file);
	}

	get inkLayer(): InkLayer | null {
		return this.ink;
	}

	toggleAnnotating(): void {
		const settings = this.plugin.settings;
		if (!settings.ink.enabled) {
			new Notice("HTML Preview: annotations are turned off in the plugin settings.");
			return;
		}
		if (!settings.allowScripts) {
			new Notice("HTML Preview: annotations need “Allow scripts” so ink can follow the page while it scrolls.", 6000);
			return;
		}
		this.ink?.setEditing(!this.ink.editing);
	}

	private async renderFile(file: TFile): Promise<void> {
		const generation = ++this.renderGeneration;
		await this.ink?.flush();
		this.teardown();
		this.contentEl.empty();
		this.contentEl.addClass("html-preview-container");

		const settings = this.plugin.settings;
		const inkEnabled = settings.ink.enabled && settings.allowScripts;
		this.annotateAction.toggleClass("is-hidden", !settings.ink.enabled);

		let html: string;
		let inkJson: string | null = null;
		try {
			html = await this.app.vault.cachedRead(file);
			if (inkEnabled) inkJson = await this.readSidecar(file);
		} catch (error) {
			this.showError(`Could not read ${file.path}.`);
			console.error("HTML Preview: failed to read file", error);
			return;
		}

		if (generation !== this.renderGeneration || this.file !== file) return;

		this.blobs = new MemoryBlobStore();
		try {
			const prepared = await preparePreviewHtml(html, file.path, {
				allowVaultAssets: settings.allowVaultAssets,
				loader: vaultAssetLoader(
					(path) => {
						const found = this.app.vault.getAbstractFileByPath(path);
						return found instanceof TFile ? found : null;
					},
					(asset) => this.app.vault.readBinary(asset),
				),
				blobs: this.blobs,
				inkBridge: inkEnabled,
			});
			if (generation !== this.renderGeneration || this.file !== file) return;
			this.mount(prepared, settings);
			if (inkEnabled) this.mountInk(file, inkJson);
		} catch (error) {
			this.blobs.revokeAll();
			this.blobs = null;
			this.showError(`Could not render ${file.path}.`);
			console.error("HTML Preview: failed to render file", error);
		}
	}

	private mount(html: string, settings: HtmlPreviewSettings): void {
		const stage = this.contentEl.createDiv();
		this.mounted = mountSandboxedHtml(stage, html, settings.allowScripts);
	}

	private mountInk(file: TFile, json: string | null): void {
		const iframe = this.mounted?.iframe;
		const stage = iframe?.parentElement;
		if (!iframe || !stage) return;
		this.ink = new InkLayer(
			stage,
			iframe,
			{
				settings: () => this.plugin.settings.ink,
				saveSettings: () => this.plugin.requestSaveSettings(),
				save: (data) => this.writeSidecar(file, data),
				onEditingChange: (editing) => {
					this.annotateAction.toggleClass("is-active", editing);
					this.annotateAction.setAttribute("aria-label", editing ? "Stop annotating" : "Annotate");
				},
			},
			json,
		);
	}

	private async readSidecar(file: TFile): Promise<string | null> {
		const sidecar = this.app.vault.getAbstractFileByPath(sidecarPathFor(file.path));
		return sidecar instanceof TFile ? this.app.vault.read(sidecar) : null;
	}

	private async writeSidecar(file: TFile, json: string): Promise<void> {
		// file.path follows renames, so ink always lands next to the current HTML file.
		const path = sidecarPathFor(file.path);
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) await this.app.vault.modify(existing, json);
		else await this.app.vault.create(path, json);
	}

	private async syncInkFromDisk(sidecar: TFile): Promise<void> {
		const ink = this.ink;
		if (!ink || ink.isDirty) return;
		const json = await this.app.vault.read(sidecar);
		if (ink === this.ink) ink.replaceFromDisk(json);
	}

	private showError(message: string): void {
		this.contentEl.empty();
		this.contentEl.createDiv({ cls: "html-preview-error", text: message });
	}

	private teardown(): void {
		this.ink?.destroy();
		this.ink = null;
		this.annotateAction.removeClass("is-active");
		this.mounted?.revoke();
		this.mounted = null;
		this.blobs?.revokeAll();
		this.blobs = null;
	}
}

class ConfirmDeleteModal extends Modal {
	constructor(
		app: App,
		private readonly file: TFile,
		private readonly withAnnotations: boolean,
		private readonly onConfirm: () => Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("Delete file");
		this.contentEl.createEl("p", {
			text: this.withAnnotations
				? `Delete “${this.file.name}” and its annotations (“${this.file.name}.annotations.json”)?`
				: `Delete “${this.file.name}”?`,
		});
		this.contentEl.createEl("p", { cls: "setting-item-description", text: "They go where Obsidian sends deleted files (Settings → Files & Links)." });
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) =>
				button
					.setButtonText("Delete")
					.setWarning()
					.onClick(() => {
						this.close();
						void this.onConfirm();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
