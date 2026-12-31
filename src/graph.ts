/** The board of connections without Obsidian: reading what Metis found, and finding room for it. */

export interface Found {
	/** Number of the note it means, from 1; 0 for a topic there is no note about yet. */
	note: number;
	/** What kind of connection it is, one or two words. */
	relation: string;
	title: string;
	/** What the topic itself is. */
	what: string;
	/** Why the two belong together. */
	why: string;
}

const clean = (s: string | undefined) => (s ?? "").replace(/\*\*|__|`/g, "").trim();

/** One connection from its fields; null when something needed is missing. */
export function found(f: Partial<Found>): Found | null {
	const got = { note: Math.max(0, Math.trunc(Number(f.note) || 0)), relation: clean(f.relation), title: clean(f.title).replace(/^[“"«]|[”"»]$/g, ""), what: clean(f.what), why: clean(f.why) };
	return got.relation && got.title && got.why ? got : null;
}

/**
 * Reads the connections while they are written, one per line:
 *   TOPIC | <note or 0> | <title> | <what it is>
 *   <note or NEW> | <relation> | <title> | <what it is> | <why>
 */
export class ConnectParser {
	private rest = "";

	constructor(
		private onTopic: (topic: { note: number; title: string; what: string }) => void,
		private onFound: (f: Found) => void,
	) {}

	feed(delta: string) {
		this.rest += delta;
		for (let i; (i = this.rest.indexOf("\n")) >= 0; ) {
			this.line(this.rest.slice(0, i));
			this.rest = this.rest.slice(i + 1);
		}
	}

	finish() {
		this.line(this.rest);
		this.rest = "";
	}

	private line(line: string) {
		const parts = line.replace(/^[\s*-]+/, "").replace(/^\|/, "").split("|").map((p) => p.trim());
		if (/^\W*TOPIC\W*$/i.test(parts[0]) && parts.length >= 3) {
			if (clean(parts[2])) this.onTopic({ note: Number(parts[1]) || 0, title: clean(parts[2]), what: clean(parts[3]) });
			return;
		}
		const isNew = /^new$/i.test(parts[0]);
		if ((!isNew && !/^\d+$/.test(parts[0])) || parts.length < 5) return;
		// A dash of its own in the last part belongs to the sentence.
		const f = found({ note: isNew ? 0 : Number(parts[0]), relation: parts[1], title: parts[2], what: parts[3], why: parts.slice(4).filter(Boolean).join(" ") });
		if (f) this.onFound(f);
	}
}

export interface Spot {
	x: number;
	y: number;
}

/** The most room a topic takes, and the word on a line. */
export const NODE = { w: 200, h: 78 };
const LABEL = { w: 130, h: 28 };
/** From one topic to the next. */
const REACH = { x: 390, y: 215 };
const FIRST = [-30, 150, 30, -150, 90, -90];

const middle = (a: Spot, b: Spot): Spot => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const touch = (a: Spot, b: Spot, w: number, h: number) => Math.abs(a.x - b.x) < w && Math.abs(a.y - b.y) < h;
const turn = (a: Spot, b: Spot, c: Spot) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const cross = (a: Spot, b: Spot, c: Spot, d: Spot) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
/** Whether the line from a to b runs across the topic at c. */
function over(a: Spot, b: Spot, c: Spot): boolean {
	for (let t = 0.05; t < 1; t += 0.05) if (touch({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, c, NODE.w / 2 + 8, NODE.h / 2 + 8)) return true;
	return false;
}

/**
 * Room for one more topic beside `from`. What already stands there never moves, so that the person
 * finds it again; the new one goes outwards, away from the middle.
 */
export function place(from: Spot, spots: Spot[], lines: [Spot, Spot][]): Spot {
	const at = (angle: number, r = 1): Spot => ({ x: Math.round(from.x + Math.cos((angle * Math.PI) / 180) * REACH.x * r), y: Math.round(from.y + Math.sin((angle * Math.PI) / 180) * REACH.y * r) });
	const free = (s: Spot) => !spots.some((o) => touch(s, o, NODE.w + 28, NODE.h + 28));
	const centre = !from.x && !from.y;
	if (centre) {
		const next = FIRST.map((a) => at(a)).find((s) => free(s) && !lines.some(([a, b]) => over(a, b, s)));
		if (next) return next;
	}
	const out = Math.atan2(from.y / REACH.y, from.x / REACH.x);
	let best: Spot | null = null;
	let least = Infinity;
	for (const r of [1, 1.3, 1.7, 2.2, 3, 4, 6])
		for (let angle = 0; angle < 360; angle += 15) {
			const s = at(angle, r);
			if (!free(s)) continue;
			const word = middle(from, s);
			let cost = r * 100 + (centre ? 0 : (1 - Math.cos((angle * Math.PI) / 180 - out)) * 160);
			for (const o of spots) {
				if (o === from || (o.x === from.x && o.y === from.y)) continue;
				if (over(from, s, o)) cost += 400;
				if (touch(word, o, (NODE.w + LABEL.w) / 2, (NODE.h + LABEL.h) / 2)) cost += 300;
			}
			for (const [a, b] of lines) {
				const other = middle(a, b);
				if (touch(s, other, (NODE.w + LABEL.w) / 2, (NODE.h + LABEL.h) / 2) || over(a, b, s)) cost += 400;
				if (touch(word, other, LABEL.w, LABEL.h)) cost += 250;
				if (cross(from, s, a, b)) cost += 150;
			}
			if (cost < least) [best, least] = [s, cost];
		}
	return best ?? { x: from.x, y: Math.max(...spots.map((s) => s.y)) + REACH.y };
}

/** Where the word stands on a line: in the middle, or as near to it as it covers nothing. */
export function word(a: Spot, b: Spot, spots: Spot[], words: Spot[]): Spot {
	const on = (t: number): Spot => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
	const free = (s: Spot) => !words.some((w) => touch(s, w, LABEL.w, LABEL.h)) && !spots.some((o) => touch(s, o, (NODE.w + LABEL.w) / 2, (NODE.h + LABEL.h) / 2));
	return [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74].map(on).find(free) ?? on(0.5);
}

/** Where the view has to stand so that everything is in it. */
export function fit(spots: Spot[], width: number, height: number): { x: number; y: number; k: number } {
	const xs = spots.map((s) => s.x);
	const ys = spots.map((s) => s.y);
	const [l, r, t, b] = [Math.min(...xs) - NODE.w / 2, Math.max(...xs) + NODE.w / 2, Math.min(...ys) - NODE.h / 2, Math.max(...ys) + NODE.h / 2];
	const k = Math.max(0.35, Math.min(1, (width - 48) / (r - l), (height - 112) / (b - t)));
	return { x: (-(l + r) / 2) * k, y: (-(t + b) / 2) * k, k };
}
