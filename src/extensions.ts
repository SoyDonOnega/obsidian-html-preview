/** The parts of Obsidian's internal view registry used here; they are not in the public typings. */
export interface ViewRegistryLike {
	getTypeByExtension?(extension: string): string | undefined;
	unregisterExtensions?(extensions: string[]): void;
}

/**
 * Free `extensions` claimed by another view (e.g. the Code Editor plugin maps html/htm to its source
 * editor). Obsidian throws on a duplicate registration, which would abort this plugin's onload.
 * Returns the extensions taken over, each with the view type that held it.
 */
export function releaseExtensions(
	registry: ViewRegistryLike | undefined,
	extensions: readonly string[],
	viewType: string,
): { extension: string; previous: string }[] {
	if (!registry?.getTypeByExtension || !registry.unregisterExtensions) return [];
	const taken: { extension: string; previous: string }[] = [];
	for (const extension of extensions) {
		const previous = registry.getTypeByExtension(extension);
		if (previous && previous !== viewType) taken.push({ extension, previous });
	}
	if (taken.length > 0) registry.unregisterExtensions(taken.map((t) => t.extension));
	return taken;
}
