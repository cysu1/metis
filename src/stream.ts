/**
 * Parsers for Claude's streamed quiz replies. They hand out pieces as soon as they are
 * complete, so the voice can start on the first sentence while Claude is still writing.
 */

export type Verdict = "right" | "partly" | "wrong";

/** Shorter pieces are joined with the next sentence, so the voice doesn't stutter. */
const MIN_SENTENCE = 25;
/** A sentence ends at . ! ? or … (maybe followed by a closing quote) and whitespace. */
const SENTENCE_END = /[.!?…]+["»«“”')\]]*\s+/g;

/**
 * Reads the examiner's reply:
 *   VERDICT: right | partly | wrong
 *   <feedback sentences>
 *   FOLLOWUP: <question, or "none">
 *   TAKEAWAY: <the idea in one sentence>   (learning only)
 *   GAPS: <what is still shaky>
 */
export class TurnParser {
	verdict: Verdict | null = null;
	/** The feedback handed out so far. */
	feedback = "";
	private text = "";
	/** Where the feedback starts in `text`, once the verdict line is complete. */
	private start = -1;
	/** Characters of the feedback already handed out. */
	private emitted = 0;

	constructor(
		private onSentence: (sentence: string) => void,
		private onVerdict: (verdict: Verdict) => void = () => undefined,
	) {}

	feed(delta: string) {
		this.text += delta;
		this.update(false);
	}

	finish(): { verdict: Verdict; feedback: string; followUp: string; gaps: string[]; takeaway: string } {
		this.update(true);
		const t = this.text;
		const gapsAt = t.search(/GAPS:/i);
		const at = t.search(/FOLLOWUP:/i);
		let followUp = at >= 0 ? t.slice(at + "FOLLOWUP:".length, [t.search(/TAKEAWAY:/i), gapsAt].filter((p) => p > at).sort((a, b) => a - b)[0]).trim() : "";
		const takeaway = t.match(/TAKEAWAY:[ \t]*([^\n]+)/i)?.[1].trim() ?? "";
		if (/^(none|empty|-|–)?[.!]?$/i.test(followUp)) followUp = "";
		// Not spoken: a short list of what was missing, for the summary.
		const gaps =
			gapsAt >= 0
				? t
						.slice(gapsAt + "GAPS:".length)
						.split("\n")
						.map((l) => l.replace(/^\s*[-–•*]\s*/, "").trim())
						.filter((l) => l && !/^(none|nothing)\.?$/i.test(l))
				: [];
		return { verdict: this.verdict ?? "partly", feedback: this.feedback, followUp, gaps, takeaway };
	}

	private update(final: boolean) {
		const t = this.text;
		if (this.start < 0) {
			const m = t.match(/VERDICT:\s*(right|partly|wrong)[^\n]*\n/i);
			if (m) {
				this.verdict = m[1].toLowerCase() as Verdict;
				this.start = m.index! + m[0].length;
				this.onVerdict(this.verdict);
			} else if (final || t.length > 80) {
				// Claude skipped the verdict line: treat everything as feedback.
				const v = t.match(/VERDICT:\s*(right|partly|wrong)/i);
				if (v) this.verdict = v[1].toLowerCase() as Verdict;
				this.start = v ? v.index! + v[0].length : 0;
			} else return;
		}

		const stop = t.search(/FOLLOWUP:|TAKEAWAY:|GAPS:/i);
		const closed = final || stop >= 0;
		const region = t.slice(this.start, stop >= 0 ? stop : t.length);

		for (;;) {
			const rest = region.slice(this.emitted);
			let cut = -1;
			SENTENCE_END.lastIndex = 0;
			for (let m; (m = SENTENCE_END.exec(rest)); ) {
				if (rest.slice(0, m.index + m[0].length).trim().length >= MIN_SENTENCE) {
					cut = m.index + m[0].length;
					break;
				}
			}
			if (cut < 0) {
				if (closed && rest.trim()) this.emit(rest, rest.length);
				return;
			}
			this.emit(rest.slice(0, cut), cut);
		}
	}

	private emit(piece: string, length: number) {
		this.emitted += length;
		const sentence = piece.replace(/\s+/g, " ").trim();
		if (!sentence) return;
		this.feedback = this.feedback ? `${this.feedback} ${sentence}` : sentence;
		this.onSentence(sentence);
	}
}

/**
 * Hands out a free-form reply (a chat answer, Markdown allowed) sentence by sentence as it
 * streams in; line breaks end a sentence too, so list items are spoken one by one.
 */
export class SentenceStream {
	text = "";
	private emitted = 0;

	constructor(private onSentence: (sentence: string) => void) {}

	feed(delta: string) {
		this.text += delta;
		this.update(false);
	}

	finish(): string {
		this.update(true);
		return this.text;
	}

	private update(final: boolean) {
		for (;;) {
			const rest = this.text.slice(this.emitted);
			let cut = -1;
			const end = /[.!?…:]+["»«“”')\]*]*\s+|\n+/g;
			for (let m; (m = end.exec(rest)); ) {
				if (rest.slice(0, m.index + m[0].length).trim().length >= MIN_SENTENCE || m[0].includes("\n")) {
					cut = m.index + m[0].length;
					break;
				}
			}
			if (cut < 0) {
				if (final && rest.trim()) {
					this.emitted += rest.length;
					this.onSentence(rest.trim());
				}
				return;
			}
			this.emitted += cut;
			const sentence = rest.slice(0, cut).replace(/\s+/g, " ").trim();
			if (sentence) this.onSentence(sentence);
		}
	}
}

export interface PlannedQuestion {
	note: number;
	question: string;
	keyPoints: string[];
	/** Which of the note's images fits, 1-based; 0 = none; undefined = Claude didn't say. */
	image?: number;
}

/** Reads the quiz plan, one question per line: QUESTION <note> | <question> | <point>; <point> | <image> */
export class PlanParser {
	private text = "";
	private done = 0;

	constructor(private onQuestion: (q: PlannedQuestion) => void) {}

	feed(delta: string) {
		this.text += delta;
		this.update(false);
	}

	finish() {
		this.update(true);
	}

	private update(final: boolean) {
		const lines = this.text.split("\n");
		const complete = final ? lines.length : lines.length - 1;
		for (; this.done < complete; this.done++) {
			const m = lines[this.done].match(/^\s*(?:QUESTION\s*)?(\d+)\s*\|\s*(.+?)\s*\|\s*(.*?)\s*(?:\|\s*(?:IMAGE\s*)?(\d+)\D*)?$/i);
			if (!m) continue;
			this.onQuestion({
				note: Number(m[1]),
				question: m[2],
				keyPoints: m[3]
					.split(";")
					.map((p) => p.trim())
					.filter(Boolean),
				image: m[4] === undefined ? undefined : Number(m[4]),
			});
		}
	}
}
