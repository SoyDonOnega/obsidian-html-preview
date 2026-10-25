/**
 * Scroll bridge between the sandboxed preview and the ink layer.
 *
 * The iframe is cross-origin (no allow-same-origin), so the parent cannot read
 * its scroll position. A tiny inline script reports scroll/size via postMessage
 * and accepts scroll requests, so ink drawn in the parent stays glued to the
 * page. Messages only ever carry numbers; the parent validates the source window
 * and every field before using them.
 *
 * The same script serves the view's Find… (window.find inside the frame, which
 * answers with a found flag) and Export to PDF… (window.print inside the frame).
 */

export const BRIDGE_TAG = "__htmlPreviewInk";
export const BRIDGE_SCRIPT_ID = "html-preview-ink-bridge";

export interface BridgeScrollMessage {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const BRIDGE_SCRIPT = `(() => {
	const TAG = ${JSON.stringify(BRIDGE_TAG)};
	const root = () => document.scrollingElement || document.documentElement;
	let queued = false;
	const post = () => {
		queued = false;
		const el = root();
		parent.postMessage({ [TAG]: 1, type: "scroll", x: scrollX, y: scrollY, width: el ? el.scrollWidth : 0, height: el ? el.scrollHeight : 0 }, "*");
	};
	const schedule = () => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(post);
	};
	addEventListener("scroll", schedule, { passive: true, capture: true });
	addEventListener("resize", schedule);
	addEventListener("load", schedule);
	if (typeof ResizeObserver === "function") new ResizeObserver(schedule).observe(document.documentElement);
	addEventListener("message", (event) => {
		const data = event.data;
		if (event.source !== parent || !data || data[TAG] !== 1) return;
		const dx = Number(data.dx), dy = Number(data.dy);
		if (data.type === "scrollBy" && isFinite(dx) && isFinite(dy)) scrollBy(dx, dy);
		if (data.type === "ping") schedule();
		if (data.type === "find" && typeof data.query === "string") {
			const sel = getSelection();
			if (!data.query) {
				if (sel) sel.removeAllRanges();
				return;
			}
			// A new query starts from the top; repeating it moves to the next (or previous) match.
			if (data.restart && sel) sel.removeAllRanges();
			const found = typeof find === "function" && find(data.query, false, data.backwards === true, true);
			parent.postMessage({ [TAG]: 1, type: "found", found: !!found }, "*");
		}
		if (data.type === "print") print();
	});
	schedule();
})();`;

export function injectBridgeScript(doc: Document): void {
	const head = doc.head ?? doc.documentElement.appendChild(doc.createElement("head"));
	for (const old of Array.from(doc.querySelectorAll(`script#${BRIDGE_SCRIPT_ID}`))) old.remove();
	const script = doc.createElement("script");
	script.id = BRIDGE_SCRIPT_ID;
	script.textContent = BRIDGE_SCRIPT;
	// Right after the CSP meta, before any page script can run.
	const csp = head.querySelector('meta[http-equiv="Content-Security-Policy" i]');
	head.insertBefore(script, csp ? csp.nextSibling : head.firstChild);
}

export function parseBridgeMessage(data: unknown): BridgeScrollMessage | null {
	if (!data || typeof data !== "object") return null;
	const raw = data as Record<string, unknown>;
	if (raw[BRIDGE_TAG] !== 1 || raw.type !== "scroll") return null;
	const fields = [raw.x, raw.y, raw.width, raw.height];
	if (!fields.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e8)) return null;
	const [x, y, width, height] = fields as number[];
	return { x: x!, y: y!, width: Math.max(0, width!), height: Math.max(0, height!) };
}

export function scrollByMessage(dx: number, dy: number): Record<string, unknown> {
	return { [BRIDGE_TAG]: 1, type: "scrollBy", dx, dy };
}

export function pingMessage(): Record<string, unknown> {
	return { [BRIDGE_TAG]: 1, type: "ping" };
}

export const MAX_FIND_LENGTH = 500;

/** Empty `query` clears the highlight; `restart` searches a changed query from the top. */
export function findMessage(query: string, backwards = false, restart = false): Record<string, unknown> {
	return { [BRIDGE_TAG]: 1, type: "find", query: query.slice(0, MAX_FIND_LENGTH), backwards, restart };
}

export function printMessage(): Record<string, unknown> {
	return { [BRIDGE_TAG]: 1, type: "print" };
}

/** The frame's answer to a find request: whether a match was selected. */
export function parseFindResult(data: unknown): boolean | null {
	if (!data || typeof data !== "object") return null;
	const raw = data as Record<string, unknown>;
	if (raw[BRIDGE_TAG] !== 1 || raw.type !== "found" || typeof raw.found !== "boolean") return null;
	return raw.found;
}
