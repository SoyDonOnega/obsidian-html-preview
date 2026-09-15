import { DOMParser, parseHTML } from "linkedom";

const parser = new DOMParser();

if (typeof globalThis.DOMParser === "undefined") {
	(globalThis as unknown as { DOMParser: typeof DOMParser }).DOMParser = class {
		parseFromString(html: string, _type?: string) {
			return parser.parseFromString(html, "text/html");
		}
	} as unknown as typeof DOMParser;
}

export function createDocument(html = "<!DOCTYPE html><html><body></body></html>"): Document {
	return parseHTML(html).document as unknown as Document;
}
