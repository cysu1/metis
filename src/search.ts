/** Finds the notes that belong to a question, and reads Claude's answer to it. */

const STOP = new Set(
	"all and any are ask but can did for get got has had her him his how its let may not now off old one our out say see she the too two use was who why yes yet you about after again also another because been before being best between both could does doing down each every example explain from give have here into just know like make many mean meaning more most much must need note notes only other over please same should show some such tell than that their them then there these they thing things this those through very want well were what when where which while will with work works would your aber alle auch dass dein deine dann denn diese diesem diesen dieser dieses eine einem einen einer erkläre erklär etwas funktioniert haben kann meine mich nicht noch notiz notizen oder sind über warum das der den dem die ein für gib hat ich ihr ist man mir mit nur sie und uns von vor was wer wie wir zum zur welche wenn wieso zwischen".split(" "),
);

const words = (text: string) =>
	text
		.toLowerCase()
		.replace(/ß/g, "ss")
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);

/** The words of a question that say what it is about. */
export function terms(question: string): string[] {
	return [...new Set(words(question).filter((w) => (w.length >= 3 || /\d/.test(w)) && !STOP.has(w)))];
}

/** "hierarchies" finds "hierarchy" and "contrasting" finds "contrast". The German endings do no harm in English. */
const stem = (w: string) => (w.length > 6 ? w.replace(/(ies|ing|ed|es|en|er|y|n|e|s)$/, "") : w.length > 4 ? w.replace(/s$/, "") : w);

export interface Searchable {
	title: string;
	body: string;
	/** Extra weight, e.g. for the chosen topic or a note from the answer before. */
	boost?: number;
}

/** Indices of the notes that fit best, best first; notes without any match stay out. */
export function rankNotes(question: string, notes: Searchable[], max: number): number[] {
	const wanted = terms(question).map(stem);
	if (!wanted.length) {
		// "And why?": only what was being talked about counts.
		return notes.map((n, i) => ({ i, s: n.boost ?? 0 })).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.i);
	}
	const texts = notes.map((n) => ({ title: ` ${words(n.title).join(" ")}`, body: ` ${words(n.body).join(" ")}` }));
	const scores = notes.map(() => 0);
	for (const w of wanted) {
		// A short word must begin a word of the note: "art" is not in "part".
		const wantedAs = w.length <= 4 ? ` ${w}` : w;
		const hits = texts.map((t) => (t.title.includes(wantedAs) ? 4 : 0) + (t.body.includes(wantedAs) ? 1 : 0));
		const found = hits.filter(Boolean).length;
		// A word that stands in every note says little about any of them.
		const rare = Math.log(1 + notes.length / Math.max(1, found));
		hits.forEach((h, i) => (scores[i] += h * rare));
	}
	return scores
		.map((s, i) => ({ i, s: s || (notes[i].boost ?? 0) >= 2 ? s + (notes[i].boost ?? 0) : 0 }))
		.filter((x) => x.s > 0)
		.sort((a, b) => b.s - a.s)
		.slice(0, max)
		.map((x) => x.i);
}

const TAIL = /(^|\n)[ \t*]*(NOTES|NEXT|PICTURE)[ \t*]*:/;

/** Whether somebody wants to understand something, not to have something done or looked up about themselves. */
export function wantsExplanation(question: string): boolean {
	const q = question.trim();
	if (/\b(explain\w*|don['’]?t (understand|get)|do not understand|simpler|more simply)\b/i.test(q)) return true;
	if (/\b(my|mine|me|i|i['’]m|today|tomorrow|yesterday)\b/i.test(q)) return false;
	return /^(and )?(what|who)( is| are|['’]s|['’]re)\b|\bwhat does\b.*\bmean\b|\bhow (does|do)\b|^(and )?why\b|\bdifference\b/i.test(q);
}

/** What the suggestions below an answer say; the parser and the instructions rely on the same words. */
export const QUIZ_ME = "Quiz me on this";
const QUIZ = /\b(quiz|test) (me|us)\b|\b(give|make|start)( me| us)? (an?|the|another) (\w+ )?quiz\b|^\W*quiz\W*$/i;
/** Only at the beginning: "The small one is read later" is an answer. */
const ENOUGH = /^\W*(ok(ay)?\W+)?(that['’]?s )?(enough|stop|i['’]?m done|done|finished|later|no more)\b/i;
/** What kind of reply a message in a conversation calls for: only a quiz or an explanation asks something that is then judged. */
export function replyKind(question: string, history: { question: string; answer: string }[]): "explain" | "quiz" | "judge" | "answer" {
	if (QUIZ.test(question)) return "quiz";
	if (wantsExplanation(question)) return "explain";
	const last = history[history.length - 1];
	if (!last || !/\?\s*$/.test(last.answer) || ENOUGH.test(question) || /\?\s*$/.test(question)) return "answer";
	return replyKind(last.question, history.slice(0, -1)) === "answer" ? "answer" : "judge";
}

/** "This is general knowledge." explains nothing; small models like to say it all the same. Only the remark goes, never a sentence about something. */
const REMARK = /(^|[.!?:…]\s+|\n)(?:(?:This|That|It|This answer|The answer|This explanation|This information) (?:is|comes|was)\b[^.!?:\n]{0,40}\bgeneral knowledge\b[^.!?:\n]{0,40}|\(?General knowledge\)?)[.!:]+(?:\s+|$)/gi;
export const withoutRemark = (text: string) => text.replace(REMARK, "$1").replace(/ ?\((?:from )?general knowledge\)/gi, "");

/**
 * Reads an answer while it streams in:
 *   <answer, light Markdown>
 *   NOTES: 1, 3 | none
 *   NEXT: <question> | <question>
 *   PICTURE: 1.2, 1.3 | draw: <what> | none
 * Only whole sentences are shown, so the lines at the end never flash up.
 */
export class AnswerParser {
	private text = "";
	shown = "";

	constructor(private onText: (piece: string) => void) {}

	feed(delta: string) {
		this.text += delta;
		this.update(false);
	}

	finish(): { answer: string; notes: number[]; next: string[]; images: { note: number; image: number }[]; draw: string } {
		this.update(true);
		const line = (name: string) => this.text.match(new RegExp(`(?:^|\\n)[ \\t*]*${name}[ \\t*]*:[ \\t*]*([^\\n]*)`))?.[1] ?? "";
		return {
			answer: this.shown.trim(),
			notes: [...new Set([...line("NOTES").matchAll(/\d+/g)].map((m) => Number(m[0])))],
			next: line("NEXT")
				.split("|")
				.map((q) => q.trim())
				.filter((q) => q && !/^(none|-)\.?$/i.test(q))
				.slice(0, 2),
			images: [...line("PICTURE").replace(/draw.*/i, "").matchAll(/(\d+)\.(\d+)/g)].slice(0, 3).map((m) => ({ note: Number(m[1]), image: Number(m[2]) })),
			draw: line("PICTURE").match(/draw[ \t:]*(.*)/i)?.[1].trim() || (/draw/i.test(line("PICTURE")) ? "the answer" : ""),
		};
	}

	private update(final: boolean) {
		const tail = this.text.search(TAIL);
		let body = tail >= 0 ? this.text.slice(0, tail) : this.text;
		if (tail < 0 && !final) {
			let end = 0;
			for (const m of body.matchAll(/[.!?…:]+["»«“”')\]*]*\s+|\n+/g)) end = m.index + m[0].length;
			body = body.slice(0, end);
		}
		// Claude sometimes copies the frame of the example along.
		body = withoutRemark(body.replace(/^\s*<answer>\s*/, "").replace(/\s*<\/answer>\s*$/, ""));
		if (body.length <= this.shown.length) return;
		const piece = body.slice(this.shown.length);
		this.shown = body;
		this.onText(piece);
	}
}
