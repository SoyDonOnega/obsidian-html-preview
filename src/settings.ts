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
	}
}
