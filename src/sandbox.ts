export function sandboxAttribute(allowScripts: boolean): string {
	// Intentionally omit allow-same-origin: that token plus allow-scripts
	// would let previewed HTML read Obsidian's origin and the vault.
	// allow-modals lets Export to PDF… open the print dialog from inside the frame.
	return allowScripts ? "allow-scripts allow-modals" : "";
}

export function sandboxContainsSameOrigin(value: string): boolean {
	return value.split(/\s+/).includes("allow-same-origin");
}

/**
 * Apply sandbox *before* assigning src, and never attach an unsandboxed iframe.
 * Some Chromium builds leak parent origin if the frame is inserted first.
 */
export function configureSandboxedIframe(
	iframe: HTMLIFrameElement,
	blobUrl: string,
	allowScripts: boolean,
): void {
	iframe.className = "html-preview-iframe";
	iframe.setAttribute("sandbox", sandboxAttribute(allowScripts));
	iframe.setAttribute("referrerpolicy", "no-referrer");
	iframe.setAttribute("title", "HTML preview");
	iframe.src = blobUrl;
}

export interface MountedPreview {
	iframe: HTMLIFrameElement;
	revoke: () => void;
}

export function mountSandboxedHtml(
	parent: HTMLElement,
	html: string,
	allowScripts: boolean,
	createObjectUrl: (data: Blob) => string = (data) => URL.createObjectURL(data),
	revokeObjectUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
): MountedPreview {
	emptyNode(parent);
	parent.classList.add("html-preview-container");

	const blobUrl = createObjectUrl(new Blob([html], { type: "text/html" }));
	const iframe = parent.ownerDocument.createElement("iframe");
	configureSandboxedIframe(iframe, blobUrl, allowScripts);
	parent.appendChild(iframe);

	return {
		iframe,
		revoke: () => {
			revokeObjectUrl(blobUrl);
			emptyNode(parent);
			parent.classList.remove("html-preview-container");
		},
	};
}

function emptyNode(node: HTMLElement): void {
	while (node.firstChild) node.removeChild(node.firstChild);
}
