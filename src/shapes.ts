/**
 * Open models lose their way in a format that is only described. With the local model each kind
 * of reply is a JSON shape that Ollama enforces; here it is turned back into the lines that the
 * parsers in stream.ts and search.ts read, while it is still being written.
 */
export type ShapeName = "answer" | "explain" | "plain" | "quiz" | "judge" | "turn" | "plan";

type Reply = Record<string, unknown>;
interface Shape {
	format: object;
	/** Which field holds which part of the described format. */
	explain: string;
	/** The fields that make up the running text, each with what stands before it; without it, "reply". */
	texts?: [field: string, before: string][];
	/** What stands before the running text, once the fields before it are known. */
	head?: (raw: string) => string;
	tail: (r: Reply) => string;
}

const text = { type: "string" };
const list = (items: object, maxItems: number, minItems = 0) => ({ type: "array", items, minItems, maxItems });
const object = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties) });
/** One line, without the characters that separate things in the line format. */
const flat = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s*[\n|]\s*/g, " ").trim();
const flats = (v: unknown) => (Array.isArray(v) ? v.map(flat).filter(Boolean) : []);

export const SHAPES: Record<ShapeName, Shape> = {
	answer: {
		format: object({ reply: text, notes: list({ type: "integer" }, 6), next: list(text, 2, 2), picture: text }),
		explain: '"reply" is only the answer itself, "notes" is NOTES, "next" is NEXT, "picture" is PICTURE.',
		tail: (r) => `\nNOTES: ${flats(r.notes).join(", ") || "none"}\nNEXT: ${flats(r.next).join(" | ")}\nPICTURE: ${flat(r.picture) || "none"}`,
	},
	// Asked for four steps in one text, small models wrote a single sentence and stopped. A field of its own for each step gets all of them.
	explain: {
		format: object({ core: text, situation: text, why: text, remember: text, check: text, notes: list({ type: "integer" }, 6), next: list(text, 2, 2), picture: text }),
		explain:
			'This is an explanation, one field per step, no labels inside. Take the term in the meaning it has in their field of work (their instructions and notes name it), and stay with it in every field: "core" says in one sentence with a child\'s words what it is; "situation" tells three to five sentences of one small situation with real things, names or numbers, in which one sees it happen; "why" gives the cause behind it in one or two sentences with "because", nothing the situation already said; "remember" is the rule to take along in one sentence, what to look at or what to do; "check" is one short question about a new small case, with real things in it and one right answer that follows from the explanation (like: Two headings, 40 and 16 pixels, which one is read first, and why?), never about what they did or have themselves, or empty when their instructions don\'t ask for that. "notes" is NOTES, "next" is NEXT, "picture" is PICTURE.',
		texts: [
			["core", ""],
			["situation", "\n\n"],
			["why", "\n\n"],
			["remember", "\n\n**Remember:** "],
			["check", "\n\n"],
		],
		tail: (r) => SHAPES.answer.tail(r),
	},
	// The same without the question at the end, for where nobody wants to be quizzed (the board of connections).
	plain: {
		format: object({ core: text, situation: text, why: text, remember: text, notes: list({ type: "integer" }, 6), next: list(text, 2, 2), picture: text }),
		explain:
			'This is an explanation, one field per step, no labels inside. Take the term in the meaning it has in their field of work (their instructions and notes name it), and stay with it in every field: "core" says in one sentence with a child\'s words what it is; "situation" tells three to five sentences of one small situation with real things, names or numbers, in which one sees it happen; "why" gives the cause behind it in one or two sentences with "because", nothing the situation already said; "remember" is the rule to take along in one sentence, what to look at or what to do. Don\'t ask them anything. "notes" is NOTES, "next" is NEXT, "picture" is PICTURE.',
		texts: [
			["core", ""],
			["situation", "\n\n"],
			["why", "\n\n"],
			["remember", "\n\n**Remember:** "],
		],
		tail: (r) => SHAPES.answer.tail(r),
	},
	// Told to quiz, they repeated the explanation instead.
	quiz: {
		format: object({ question: text }),
		explain: 'They want to be quizzed. "question" is one single question about the concept of the conversation: a small case from their field of work in which this concept decides, and what happens there or what they would do, and why. It has one right answer that follows from what was explained. Never ask for the definition, never give the answer away.',
		texts: [["question", ""]],
		tail: () => "\nNOTES: none\nNEXT: I don't know | Enough for today\nPICTURE: none",
	},
	judge: {
		format: object({ verdict: { type: "string", enum: ["right", "half", "wrong", "does not know"] }, feedback: text, hint: text, question: text }),
		explain:
			'Their message answers the question you asked last. First work out the right answer from what was explained, then compare. "verdict" judges it by its meaning, not its words. "feedback" is one or two sentences to them: what is right about it, and what exactly is missing or wrong. When it was not right and they had no hint yet, "hint" is one sentence that helps them find it themselves without saying the solution, and "question" asks the same thing again in simpler words. When it was right, or they already had a hint, "hint" is empty, "feedback" also says the solution and its reason, and "question" is the next question about a new small case.',
		texts: [
			["feedback", ""],
			["hint", "\n\n"],
			["question", "\n\n"],
		],
		tail: () => "\nNOTES: none\nNEXT: I don't know | Enough for today\nPICTURE: none",
	},
	turn: {
		format: object({ verdict: { type: "string", enum: ["right", "partly", "wrong"] }, reply: text, followUp: text, takeaway: text, gaps: list(text, 3) }),
		explain: '"verdict" is VERDICT, "reply" is only what you say, "followUp" is FOLLOWUP, "takeaway" is the idea in one sentence of at most 14 words, "gaps" is GAPS.',
		head: (raw) => `VERDICT: ${raw.match(/"verdict"\s*:\s*"(\w+)"/)?.[1] ?? "partly"}\n`,
		tail: (r) => `\nFOLLOWUP: ${flat(r.followUp) || "none"}\nTAKEAWAY: ${flat(r.takeaway)}\nGAPS:\n${flats(r.gaps).map((g) => `- ${g}`).join("\n") || "- none"}`,
	},
	plan: {
		format: object({ questions: list(object({ note: { type: "integer" }, question: text, points: list(text, 4, 1), image: { type: "integer" } }), 12, 1) }),
		explain: 'Each entry of "questions" is one QUESTION line; "points" are its key points.',
		tail: (r) =>
			(Array.isArray(r.questions) ? (r.questions as Reply[]) : [])
				.map((q) => `QUESTION ${Number(q.note)} | ${flat(q.question).replace(/;/g, ",")} | ${flats(q.points).map((p) => p.replace(/;/g, ",")).join("; ")} | ${Number(q.image) || 0}\n`)
				.join(""),
	},
};

/** Hands out the "reply" of a JSON object as it is being written, the other parts at the end. */
export class ShapeReader {
	private raw = "";
	/** Where the text starts, and how far it was read; -1 between two fields. */
	private at = -1;
	private closed = false;
	/** Which of the text fields it is, where the search for it starts, and its first words. */
	private field = 0;
	private from = 0;
	private first: string | null = "";

	constructor(
		private shape: Shape,
		private onText: (piece: string) => void,
	) {}

	feed(delta: string) {
		this.raw += delta;
		if (this.closed) return;
		const fields = this.shape.texts ?? [["reply", ""]];
		if (this.at < 0) {
			const m = this.raw.slice(this.from).match(new RegExp(`"${fields[this.field][0]}"\\s*:\\s*"`));
			if (!m) return;
			this.at = this.from + m.index! + m[0].length;
			if (!this.field && this.shape.head) this.onText(this.shape.head(this.raw));
		}
		let ended = false;
		let i = this.at;
		for (; i < this.raw.length; i++) {
			if (this.raw[i] === '"') {
				ended = true;
				break;
			}
			if (this.raw[i] !== "\\") continue;
			const length = this.raw[i + 1] === "u" ? 6 : 2;
			// The rest of the escape is still on its way.
			if (i + length > this.raw.length) break;
			i += length - 1;
		}
		const piece = this.raw.slice(this.at, i);
		this.at = i;
		this.say(piece ? (JSON.parse(`"${piece.replace(/[\n\r\t]/g, " ")}"`) as string) : "", fields[this.field][1], ended);
		if (!ended) return;
		if (++this.field === fields.length) {
			this.closed = true;
			return;
		}
		this.from = i + 1;
		this.at = -1;
		this.first = "";
		this.feed("");
	}

	/** With several fields, the first words wait until it is clear whether the model wrote the label itself. */
	private say(piece: string, before: string, ended: boolean) {
		if (!this.shape.texts || this.first === null) {
			if (piece) this.onText(piece);
			return;
		}
		this.first += piece;
		if (this.first.length < 14 && !ended) return;
		const start = this.first.replace(/^[\s*]*(remember|core|situation|why|reason)\s*\**\s*:[\s*]*/i, "").trimStart();
		this.first = null;
		if (start.trim()) this.onText(before + start);
	}

	/** Throws when the reply broke off. */
	finish() {
		this.onText(this.shape.tail(JSON.parse(this.raw) as Reply));
	}
}
