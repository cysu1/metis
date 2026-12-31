/** Cuts the drawing out of Claude's reply; null when there is none or it broke off. */
export function svgText(reply: string): string | null {
	const from = reply.indexOf("<svg");
	const to = reply.lastIndexOf("</svg>");
	return from >= 0 && to > from ? reply.slice(from, to + 6) : null;
}

/** A file name out of a question or a note's title. */
export function drawingName(title: string): string {
	const plain = title.replace(/[\\/:*?"<>|#^[\]“”]/g, " ").replace(/\s+/g, " ").trim();
	const short = plain.length > 50 ? plain.slice(0, 50).replace(/\s+\S*$/, "") : plain;
	return `Metis ${short || "drawing"}`.replace(/[. ]+$/, "");
}
