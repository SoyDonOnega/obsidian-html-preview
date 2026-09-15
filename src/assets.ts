import { TFile } from "obsidian";
import { MAX_ASSET_BYTES } from "./constants";
import type { AssetLoader, BlobStore } from "./rewrite";

export class MemoryBlobStore implements BlobStore {
	private readonly urls: string[] = [];

	create(data: ArrayBuffer, mime: string): string {
		const url = URL.createObjectURL(new Blob([data], { type: mime }));
		this.urls.push(url);
		return url;
	}

	revokeAll(): void {
		for (const url of this.urls) URL.revokeObjectURL(url);
		this.urls.length = 0;
	}
}

export function vaultAssetLoader(getFile: (path: string) => TFile | null, readBinary: (file: TFile) => Promise<ArrayBuffer>): AssetLoader {
	return {
		async read(path: string): Promise<ArrayBuffer | null> {
			const file = getFile(path);
			if (!file) return null;
			if (file.stat.size > MAX_ASSET_BYTES) return null;
			return readBinary(file);
		},
	};
}
