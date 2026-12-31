import { Notice, setIcon } from "obsidian";
import type { ClaudeClient } from "./claude";
import { drawingName, svgText } from "./drawing";
import type { NoteImage } from "./main";

/** Pictures from a note, or one that Claude draws: an SVG, which may move like a GIF. */

const SVG = "http://www.w3.org/2000/svg";
/** What Claude's drawing may consist of; anything else is left out. */
const ALLOWED = new Set(
	"svg g defs title desc path line polyline polygon rect circle ellipse text tspan marker lineargradient radialgradient stop clippath mask use animate animatetransform animatemotion mpath set".split(" "),
);

interface Look {
	ink: string;
	accent: string;
	/** Behind the drawing once it leaves the page: light lines would vanish on a light note. */
	paper: string;
}

/** Leaves out what moves. */
function still(svg: string): string {
	const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
	for (const el of [...doc.querySelectorAll("*")]) if (/^(animate|set$)/i.test(el.localName)) el.remove();
	return new XMLSerializer().serializeToString(doc.documentElement);
}

/** Checks and cleans the drawing and gives it the colours of the page: to show here, and to take along. */
function prepare(source: string, { ink, accent, paper }: Look): { here: string; away: string } | null {
	const text = source.includes("xmlns=") ? source : source.replace("<svg", `<svg xmlns="${SVG}"`);
	const doc = new DOMParser().parseFromString(text, "image/svg+xml");
	const root = doc.documentElement;
	if (doc.querySelector("parsererror") || root.localName !== "svg" || !root.getAttribute("viewBox")) return null;
	for (const el of [root, ...root.querySelectorAll("*")]) {
		const name = el.localName.toLowerCase();
		if (!ALLOWED.has(name)) {
			el.remove();
			continue;
		}
		for (const a of [...el.attributes]) {
			const outside = /href$/i.test(a.name) ? !a.value.startsWith("#") : /url\(\s*["']?[^#"'\s]/i.test(a.value);
			// An animation must not write what isn't allowed to stand there.
			const target = a.name === "attributeName" && /^on|href$/i.test(a.value);
			if (outside || target || /^on/i.test(a.name)) el.removeAttribute(a.name);
		}
	}
	const [x, y, w, h] = root.getAttribute("viewBox")!.split(/[\s,]+/).map(Number);
	if (!(w > 0 && h > 0)) return null;
	// Without a size of its own, the picture would have no proportions to scale by.
	root.setAttribute("width", String(w));
	root.setAttribute("height", String(h));
	root.setAttribute("style", `color:${ink};--accent:${accent};font-family:-apple-system,system-ui,sans-serif`);
	const here = new XMLSerializer().serializeToString(root);
	const back = doc.createElementNS(SVG, "rect");
	for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx: 8, fill: paper })) back.setAttribute(k, String(v));
	root.prepend(back);
	return { here, away: new XMLSerializer().serializeToString(root) };
}

const dataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** The drawing as a still PNG, for every place that isn't an Obsidian note. */
async function png(svg: string): Promise<Blob> {
	const img = createEl("img", { attr: { src: dataUrl(still(svg)) } });
	await img.decode();
	const scale = Math.min(3, 1600 / img.naturalWidth);
	const canvas = createEl("canvas", { attr: { width: String(Math.round(img.naturalWidth * scale)), height: String(Math.round(img.naturalHeight * scale)) } });
	canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
	return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No picture"))), "image/png"));
}

export interface CopiedDrawing {
	name: string;
	svg: string;
	/** The file it became when it was first pasted. */
	path?: string;
}
/** Drawings copied since Obsidian started, by the text that stands for them on the clipboard. */
const copied = new Map<string, CopiedDrawing>();
export const copiedDrawing = (text: string): CopiedDrawing | null => copied.get(text.trim()) ?? null;

async function copyDrawing(title: string, svg: string) {
	const base = drawingName(title);
	let name = base;
	for (let i = 2; copied.has(`![[${name}.svg]]`) && copied.get(`![[${name}.svg]]`)!.svg !== svg; i++) name = `${base} ${i}`;
	const text = `![[${name}.svg]]`;
	if (!copied.has(text)) copied.set(text, { name, svg });
	const note = new Blob([text], { type: "text/plain" });
	try {
		await navigator.clipboard.write([new ClipboardItem({ "text/plain": note, "image/png": png(svg) })]);
	} catch {
		// Without the PNG, pasting into a note still works.
		await navigator.clipboard.writeText(text);
	}
}

/** A picture with a line below that says where it comes from. */
function frame(src: string, alt: string, credit: string, copy: () => Promise<void>): HTMLElement {
	const el = createDiv("mt-figure mt-talk-picture");
	const img = el.createEl("img", { attr: { src, alt } });
	const foot = el.createDiv("mt-talk-foot");
	const line = foot.createDiv({ cls: "mt-talk-sources", text: credit });
	const button = foot.createEl("button", { cls: "mt-round", attr: { type: "button", "aria-label": "Copy picture" } });
	setIcon(button, "copy");
	let back = 0;
	button.onclick = async () => {
		try {
			await copy();
		} catch {
			new Notice("Metis: the picture could not be copied.");
			return;
		}
		setIcon(button, "check");
		button.firstElementChild?.addClass("mt-pop-in");
		button.setAttribute("aria-label", "Copied, paste it into a note");
		window.clearTimeout(back);
		back = window.setTimeout(() => {
			setIcon(button, "copy");
			button.setAttribute("aria-label", "Copy picture");
		}, 2000);
	};
	// It loads after the text is in place: bring it into view if the reader is still there.
	img.onload = () => {
		const scroller = el.closest(".view-content");
		if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < el.offsetHeight + 160) scroller.scrollTop = scroller.scrollHeight;
	};
	img.onerror = () => {
		img.remove();
		button.remove();
		line.setText(`The picture “${alt}” could not be loaded.`);
	};
	return el;
}

export const notePicture = (image: NoteImage, title: string): HTMLElement => frame(image.src, image.label, `From your note “${title}”`, () => navigator.clipboard.writeText(image.embed));

/** Asks Claude for a drawing. null: Claude can't draw this well, or the drawing was unusable. */
export async function drawPicture(client: ClaudeClient, what: { title: string; note: string; explanation: string; wish?: string }): Promise<HTMLElement | null> {
	const source = svgText(await client.draw(what));
	if (!source) return null;
	const probe = activeDocument.body.createDiv({ cls: "mt-view mt-probe" });
	const ink = getComputedStyle(probe).color;
	const accent = getComputedStyle(probe.createSpan()).color;
	const paper = getComputedStyle(probe).backgroundColor;
	probe.remove();
	const svg = prepare(source, { ink, accent, paper });
	// As an image, the drawing can neither run code nor load anything.
	if (!svg) return null;
	const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	return frame(dataUrl(calm ? still(svg.here) : svg.here), `Drawing about ${what.title}`, "Drawn by Metis (AI), may be inaccurate", () => copyDrawing(what.title, svg.away));
}
