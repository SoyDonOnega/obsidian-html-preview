const MIME_BY_EXTENSION: Record<string, string> = {
	html: "text/html",
	htm: "text/html",
	css: "text/css",
	js: "text/javascript",
	mjs: "text/javascript",
	json: "application/json",
	svg: "image/svg+xml",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	ico: "image/x-icon",
	bmp: "image/bmp",
	avif: "image/avif",
	woff: "font/woff",
	woff2: "font/woff2",
	ttf: "font/ttf",
	otf: "font/otf",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	mp4: "video/mp4",
	webm: "video/webm",
};

export function mimeFromPath(path: string): string {
	const dot = path.lastIndexOf(".");
	if (dot < 0 || dot === path.length - 1) return "application/octet-stream";
	const ext = path.slice(dot + 1).toLowerCase();
	return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

export function isTextCss(path: string): boolean {
	return path.toLowerCase().endsWith(".css");
}
