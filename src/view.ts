import { FileView, TFile, WorkspaceLeaf } from "obsidian";
import { vaultAssetLoader, MemoryBlobStore } from "./assets";
import { HTML_EXTENSIONS, VIEW_TYPE_HTML_PREVIEW, type HtmlPreviewSettings } from "./constants";
import { preparePreviewHtml } from "./rewrite";
import { mountSandboxedHtml, type MountedPreview } from "./sandbox";
import type HtmlPreviewPlugin from "./main";

export class HtmlPreviewView extends FileView {
	navigation = true;
	private mounted: MountedPreview | null = null;
	private blobs: MemoryBlobStore | null = null;
	private renderGeneration = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: HtmlPreviewPlugin,
	) {
		super(leaf);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && file.path === this.file?.path) {
					void this.reload();
				}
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
		this.teardown();
	}

	async onLoadFile(file: TFile): Promise<void> {
		await this.renderFile(file);
	}

	async onUnloadFile(_file: TFile): Promise<void> {
		this.renderGeneration++;
		this.teardown();
	}

	async reload(): Promise<void> {
		if (this.file) await this.renderFile(this.file);
	}

	private async renderFile(file: TFile): Promise<void> {
		const generation = ++this.renderGeneration;
		this.teardown();
		this.contentEl.empty();
		this.contentEl.addClass("html-preview-container");

		let html: string;
		try {
			html = await this.app.vault.cachedRead(file);
		} catch (error) {
			this.showError(`Could not read ${file.path}.`);
			console.error("HTML Preview: failed to read file", error);
			return;
		}

		if (generation !== this.renderGeneration || this.file !== file) return;

		const settings = this.plugin.settings;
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
			});
			if (generation !== this.renderGeneration || this.file !== file) return;
			this.mount(prepared, settings);
		} catch (error) {
			this.blobs.revokeAll();
			this.blobs = null;
			this.showError(`Could not render ${file.path}.`);
			console.error("HTML Preview: failed to render file", error);
		}
	}

	private mount(html: string, settings: HtmlPreviewSettings): void {
		this.mounted = mountSandboxedHtml(this.contentEl, html, settings.allowScripts);
	}

	private showError(message: string): void {
		this.contentEl.empty();
		this.contentEl.createDiv({ cls: "html-preview-error", text: message });
	}

	private teardown(): void {
		this.mounted?.revoke();
		this.mounted = null;
		this.blobs?.revokeAll();
		this.blobs = null;
	}
}
