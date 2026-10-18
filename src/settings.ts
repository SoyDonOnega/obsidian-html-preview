import { App, PluginSettingTab, Setting } from "obsidian";
import type HtmlPreviewPlugin from "./main";

export class HtmlPreviewSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: HtmlPreviewPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("p", {
			text: "HTML files open in a sandboxed iframe. The frame never receives allow-same-origin, so previewed pages cannot read Obsidian or the rest of the vault.",
		});

		new Setting(containerEl)
			.setName("Allow scripts")
			.setDesc("Run JavaScript inside the preview iframe. Remote scripts are still blocked by the preview Content-Security-Policy.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.allowScripts).onChange(async (value) => {
					this.plugin.settings.allowScripts = value;
					await this.plugin.saveSettings();
					await this.plugin.refreshOpenPreviews();
				}),
			);

		new Setting(containerEl)
			.setName("Allow vault assets")
			.setDesc(
				"Rewrite relative images, stylesheets, and similar resources to blob URLs read from this vault. Remote http(s) assets stay blocked.",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.allowVaultAssets).onChange(async (value) => {
					this.plugin.settings.allowVaultAssets = value;
					await this.plugin.saveSettings();
					await this.plugin.refreshOpenPreviews();
				}),
			);

		new Setting(containerEl).setName("Annotations").setHeading();

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "A GoodNotes-style ink layer drawn over the preview (pen, highlighter, eraser, lasso, shapes, text, laser pointer). Ink is saved next to the page as “page.html.annotations.json”; the HTML file itself is never modified. Needs “Allow scripts” so ink can follow the page while it scrolls.",
		});

		new Setting(containerEl)
			.setName("Enable annotations")
			.setDesc("Show saved ink over previews and add the Annotate button to the view header.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.ink.enabled).onChange(async (value) => {
					this.plugin.settings.ink.enabled = value;
					await this.plugin.saveSettings();
					await this.plugin.refreshOpenPreviews();
				}),
			);

		this.inkToggle(
			"Stylus only",
			"Only a pen/stylus draws; fingers scroll the page. Without it, two fingers scroll while annotating.",
			"stylusOnly",
		);
		this.inkToggle("Draw and hold", "Pause at the end of a pen stroke to turn it into a clean line or shape.", "drawAndHold");
		this.inkToggle("Straight highlighter", "The highlighter always draws straight lines (hold Shift for a one-off).", "straightHighlighter");
	}

	private inkToggle(name: string, desc: string, key: "stylusOnly" | "drawAndHold" | "straightHighlighter"): void {
		new Setting(this.containerEl)
			.setName(name)
			.setDesc(desc)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.ink[key]).onChange(async (value) => {
					this.plugin.settings.ink[key] = value;
					await this.plugin.saveSettings();
				}),
			);
	}
}
