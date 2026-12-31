import { ButtonComponent, Notice, TFile, setIcon } from "obsidian";
import { describeError, type ClaudeClient } from "./claude";
import type MetisPlugin from "./main";
import type { NoteImage } from "./main";
import { ORB_ICON, thinkingRow, VoiceOrb, type OrbState } from "./orb";
import { Entrances, Words } from "./motion";
import { drawPicture, notePicture } from "./picture";
import { TurnParser, type Verdict } from "./stream";
import { nodeOf } from "./platform";
import { command } from "./talk";
import type { Speaker } from "./voice";

interface Turn {
	question: string;
	answer?: string;
	feedback?: string;
	verdict?: Verdict;
}

interface Item {
	notePath: string;
	title: string;
	note: string;
	keyPoints: string[];
	/** The opening question, then any follow-ups. */
	turns: Turn[];
	verdict: Verdict | null;
	/** Shown once the first answer has feedback, so it doesn't give the answer away. */
	image: NoteImage | null;
	/** Built once and moved between renders, so a GIF doesn't restart with every sentence. */
	figure?: HTMLElement;
	/** The picture was asked for, so it shows before the idea is settled. */
	shown?: boolean;
	drawing?: "busy" | "none";
	/** What was missing, vague or wrong, for the summary (explaining only). */
	gaps: string[];
	/** The idea in one sentence, to keep. */
	takeaway?: string;
	/** What Metis said about the explanation itself, before talking freely (explaining only). */
	review?: string;
}

type Phase = "preparing" | "speaking" | "waiting" | "typing" | "thinking" | "between" | "done" | "failed";

/** What to quiz about: the notes in general, or one note. */
export interface QuizRequest {
	file?: TFile;
	/** Explain one note freely instead of answering questions. */
	explain?: boolean;
}

/** Follow-ups on the biggest gap after an explanation. */
const EXPLAIN_FOLLOW_UPS = 2;

export interface QuizScope {
	request: QuizRequest;
	files: TFile[];
	questions: number;
}

/** What the quiz needs from the view that shows it. */
export interface TalkHost {
	render(): void;
	markdown(parent: HTMLElement, text: string, sourcePath?: string): HTMLElement;
	openNote(path: string): void;
	/** Back to where one came from. */
	exit(): void;
	/** Puts everything away; it can be opened again as it is. */
	close(): void;
	restart(request: QuizRequest): void;
	/** Puts the keyboard back on the view. */
	focus(): void;
}

/** What the animation shows in each phase. */
const ORB: Record<Phase, OrbState> = {
	preparing: "think",
	speaking: "speak",
	thinking: "think",
	waiting: "idle",
	typing: "idle",
	between: "idle",
	// The summary is spoken here.
	done: "speak",
	failed: "idle",
};
const DONT_KNOW = "I don't know";
/** Ways to ask for help; tapping one says it. They don't use up a step of the conversation. */
const HINT = "Give me a hint";
const EXPLAIN = "Explain it simply";
const EXAMPLE = "Give me an example";
const NEXT = "Next";
const SHOW = "Show me";
const FINISH = "Finish";
const HELP = new Set([HINT, EXPLAIN, EXAMPLE]);
/** Learning takes more steps than a check: these come on top of the follow-ups in the settings. */
const LEARN_STEPS = 3;

/**
 * A quiz: Metis asks one question per note, reads the answer, gives feedback and may dig
 * deeper with a follow-up before moving on. On request it reads its part aloud.
 */
export class Quiz {
	private items: Item[] = [];
	private fresh = new Entrances();
	private words = new Words();
	/** Claude has finished writing the questions. */
	private planned = false;
	private waiting: (() => void)[] = [];
	private index = 0;
	private phase: Phase = "preparing";
	private message = "";
	private typed = "";
	private ended = false;
	/** The person wrote "stop": finish with what was asked so far. */
	private stoppedEarly = false;
	private speaker: Speaker;
	private answered: ((text: string) => void) | null = null;
	/** Typed or tapped while Claude was still talking. */
	private early: string | null = null;
	/** The input line; moved between renders, so what is typed and the cursor survive. */
	private dock = createDiv("mt-talk-dock");
	private chips = this.dock.createDiv("mt-talk-chips");
	private composer = this.dock.createDiv("mt-talk-composer");
	private input = this.composer.createEl("textarea", { attr: { rows: "1" } });
	private action = this.composer.createDiv("mt-talk-action");
	private orb: VoiceOrb | null = null;

	constructor(
		private plugin: MetisPlugin,
		private client: ClaudeClient,
		readonly scope: QuizScope,
		private host: TalkHost,
	) {
		this.speaker = plugin.speaker();
		// The whole shape is the input, not just the line of text in it.
		this.composer.onclick = (e) => e.target === this.composer && this.input.focus();
		this.input.oninput = () => {
			const had = !!this.typed.trim();
			this.typed = this.input.value;
			if (had !== !!this.typed.trim()) this.renderDock();
		};
		if (this.settings.animation) this.orb = new VoiceOrb(() => this.speaker.sound());
	}

	private get settings() {
		return this.plugin.data.settings;
	}

	/** It is Metis' turn. */
	get working(): boolean {
		return this.phase === "preparing" || this.phase === "thinking";
	}

	/** The panel was closed or opened again. */
	away() {
		this.speaker.stop();
		this.orb?.hold();
	}
	back() {
		this.orb?.resume();
	}

	/** Steps of conversation about one note. */
	private get steps(): number {
		return this.explaining ? EXPLAIN_FOLLOW_UPS : this.settings.followUps + LEARN_STEPS;
	}

	private get explaining(): boolean {
		return !!this.scope.request.explain;
	}

	private set(phase: Phase) {
		if (this.ended) return;
		this.phase = phase;
		this.host.render();
	}

	dispose() {
		this.ended = true;
		this.answered = null;
		this.speaker.stop();
		this.orb?.close();
		this.client.cancel();
		this.wake();
	}

	// ── Flow ─────────────────────────────────────────────────────────────

	async run() {
		let planError: unknown = null;
		if (this.explaining) {
			const file = this.scope.files[0];
			const note = await this.plugin.noteBody(file);
			const [image] = await this.plugin.noteImages(file);
			this.items.push({
				notePath: file.path,
				title: file.basename,
				note,
				keyPoints: [],
				turns: [{ question: `Explain your note “${file.basename}” in your own words, as if you were teaching it to someone who doesn't know it yet. Take your time.` }],
				verdict: null,
				image: image ?? null,
				gaps: [],
			});
			this.planned = true;
		} else try {
			const notes = await Promise.all(
				this.scope.files.map(async (file) => ({
					file,
					content: await this.plugin.noteBody(file),
					images: await this.plugin.noteImages(file),
				})),
			);
			// The quiz starts with the first question while Claude is still writing the rest.
			void this.client
				.quizPlan(
					notes.map((n) => ({
						title: n.file.basename,
						content: n.content,
						images: n.images.map((img) => (img.section ? `${img.label} (under “${img.section}”)` : img.label)),
					})),
					this.scope.questions,
					(q) => {
						if (this.items.length >= this.scope.questions || this.stoppedEarly) return;
						const n = notes[q.note - 1];
						// Without a choice from Claude, a note's first image is usually its main demonstration.
						const image = (q.image === undefined ? n.images[0] : n.images[q.image - 1]) ?? null;
						this.items.push({
							notePath: n.file.path,
							title: n.file.basename,
							note: n.content,
							keyPoints: q.keyPoints,
							turns: [{ question: q.question }],
							verdict: null,
							image,
							gaps: [],
						});
						this.wake();
					},
				)
				.catch((err: unknown) => {
					planError = err;
				})
				.finally(() => {
					this.planned = true;
					this.wake();
				});
		} catch (err) {
			planError = err;
			this.planned = true;
		}

		for (this.index = 0; !this.ended && !this.stoppedEarly; this.index++) {
			const item = await this.nextItem();
			if (!item || this.ended) break;
			await this.examine(item);
		}
		// Ended early: the summary covers the questions that were asked.
		if (this.stoppedEarly) this.items = this.items.slice(0, Math.min(this.items.length, this.index + 1)).filter((i) => i.turns.some((t) => t.answer));
		if (this.ended) return;
		if (this.stoppedEarly && !this.items.length) return this.host.exit();
		if (!this.items.length) {
			this.message = planError ? describeError(planError) : "Metis asked no questions.";
			this.set("failed");
			return;
		}
		await this.finish();
	}

	/** The question at the current index, waiting for Claude to write it; null when the plan has no more. */
	private nextItem(): Promise<Item | null> {
		return new Promise((resolve) => {
			const check = () => {
				if (this.ended) resolve(null);
				else if (this.items[this.index]) resolve(this.items[this.index]);
				else if (this.planned) resolve(null);
				else this.waiting.push(check);
			};
			check();
		});
	}

	private wake() {
		const waiting = this.waiting;
		this.waiting = [];
		for (const check of waiting) check();
	}

	private async examine(item: Item) {
		let followUps = 0;
		let speak = true;
		/** A reply sent while the feedback was still being read, to use instead of waiting for one. */
		let pending: string | null = null;
		while (!this.ended) {
			const turn = item.turns[item.turns.length - 1];
			if (speak) {
				this.set("speaking");
				await this.speaker.speak(turn.question);
				if (this.ended) return;
			}
			const answer = pending ?? (await this.answer());
			pending = null;
			if (this.ended) return;
			turn.answer = answer;
			const helped = HELP.has(answer);

			const order = command(answer);
			if (order) {
				turn.answer = undefined;
				if (order === "repeat") {
					speak = true;
					continue;
				}
				if (order === "show") {
					this.show(item);
					speak = false;
					continue;
				}
				// The reply to Claude's feedback is optional; a command there just moves on.
				if (!turn.question) item.turns.pop();
				if (order === "end") this.stoppedEarly = true;
				return;
			}

			this.set("thinking");
			// Feedback is spoken sentence by sentence while Claude is still writing it.
			const speech = this.speaker.queue();
			const parser = new TurnParser(
				(sentence) => {
					turn.feedback = parser.feedback;
					if (this.phase === "thinking") this.set("speaking");
					else this.host.render();
					speech.push(sentence);
				},
				(verdict) => {
					turn.verdict = item.verdict = verdict;
					if (verdict === "right") this.plugin.sounds.play("correct");
				},
			);
			try {
				await this.client.quizTurn(
					{
						note: item.note,
						question: turn.question,
						keyPoints: item.keyPoints,
						history: item.turns.slice(0, -1).map((t) => ({ question: t.question, answer: t.answer ?? "", feedback: t.feedback ?? "" })),
						answer,
						followUpAllowed: followUps < this.steps,
						explain: this.explaining,
					},
					parser,
				);
			} catch (err) {
				if (this.ended) return;
				// Keep a reply that was cut off midway; without any feedback, ask for the answer again.
				if (!parser.feedback) {
					speech.end();
					turn.answer = undefined;
					turn.verdict = undefined;
					// What they wrote goes back into the line instead of being lost.
					if (!helped && !this.typed.trim()) this.typed = answer;
					this.message = `Metis did not answer: ${describeError(err)}`;
					speak = false;
					continue;
				}
			}
			if (this.ended) return;

			const result = parser.finish();
			speech.end();
			turn.feedback = result.feedback;
			turn.verdict = item.verdict = result.verdict;
			if (result.takeaway) item.takeaway = result.takeaway;
			item.gaps = result.gaps;
			if (!this.free) item.review = result.feedback;
			this.set("speaking");
			await speech.done;
			if (this.ended) return;

			// Sent while the feedback was still being read: an objection or a question gets an answer.
			if (this.early !== null) {
				const reply = await this.answer();
				if (this.ended) return;
				const order = command(reply);
				if (order === "end") {
					this.stoppedEarly = true;
					return;
				}
				if (order === "skip") return;
				if (!order) {
					item.turns.push({ question: "" });
					pending = reply;
					speak = false;
					continue;
				}
				if (order === "show") this.show(item);
				else {
					this.set("speaking");
					await this.speaker.speak(result.feedback);
					if (this.ended) return;
				}
			}
			if (!result.followUp || followUps >= this.steps || item.turns.length > 14) {
				this.free = this.explaining;
				// The idea is settled. A moment to read, and room for a question of their own.
				const more = await this.between();
				if (this.ended || more === null) return;
				item.turns.push({ question: "" });
				pending = more;
				speak = false;
				continue;
			}
			if (!helped) followUps++;
			speak = true;
			item.turns.push({ question: result.followUp });
		}
	}

	/** Waits for the next answer. */
	private answer(): Promise<string> {
		return new Promise((resolve) => {
			this.answered = (text) => {
				this.answered = null;
				this.message = "";
				resolve(text);
			};
			const early = this.early;
			this.early = null;
			if (early !== null) this.answered(early);
			else if (this.message) this.set("waiting");
			else {
				this.set("typing");
				this.input.focus({ preventScroll: true });
			}
		});
	}

	/** After an idea is settled: resolves with a question of theirs, or null to go on. */
	private between(): Promise<string | null> {
		return new Promise((resolve) => {
			this.answered = (text) => {
				const item = this.items[this.index];
				if (item && command(text) === "show") return this.show(item);
				this.answered = null;
				resolve(command(text) === "skip" ? null : text);
			};
			this.set("between");
			this.input.focus({ preventScroll: true });
		});
	}

	/** The note is explained; now they talk about it until the person is done (explaining only). */
	private free = false;

	/** Shows the note's picture, or has Claude draw one. The conversation carries on meanwhile. */
	private show(item: Item) {
		if (item.image || item.figure) {
			item.shown = true;
			return this.host.render();
		}
		if (item.drawing === "busy") return;
		item.drawing = "busy";
		this.host.render();
		const said = item.turns.flatMap((t) => [t.question, t.feedback ?? ""]).filter(Boolean).slice(-4);
		void drawPicture(this.client, { title: item.title, note: item.note, explanation: said.join("\n") })
			.catch((err) => {
				if (!this.ended) new Notice(`Metis: ${describeError(err)}`, 8000);
				return null;
			})
			.then((picture) => {
				item.drawing = picture ? undefined : "none";
				if (picture) {
					item.figure = picture;
					item.shown = true;
				}
				if (!this.ended && this.phase !== "done") this.host.render();
			});
	}

	private async finish() {
		await this.plugin.recordQuiz(this.items.filter((i) => i.verdict).map((i) => ({ path: i.notePath, right: i.verdict === "right" })));
		this.set("done");
		this.plugin.sounds.play("done");
		await this.speaker.speak(this.explaining ? "Thank you. Below you can see what was still missing." : this.summary());
	}

	private summary(): string {
		const total = this.items.length;
		const count = this.items.filter((i) => i.verdict === "right").length;
		if (count === total) return count === 1 ? "You've got it." : `You've got ${count === 2 ? "both" : `all ${count}`} ideas.`;
		if (!count) return total === 1 ? "This is still shaky." : "The ideas are still shaky.";
		return `You've got ${count} of ${total} ideas.`;
	}

	// ── Actions ──────────────────────────────────────────────────────────

	private skipSpeech() {
		this.speaker.stop();
	}

	/** Answers with this text now, also in the middle of Claude's sentence. */
	private say(text: string) {
		if (this.answered) {
			const answered = this.answered;
			answered(text);
		} else if (this.phase === "speaking") {
			this.early = text;
			this.speaker.stop();
		}
	}

	private submitTyped() {
		const text = this.typed.trim();
		if (!text || (!this.answered && this.phase !== "speaking")) return;
		this.typed = this.input.value = "";
		this.say(text);
	}

	/** Returns true when the key was handled. */
	onKey(e: KeyboardEvent): boolean {
		// Enter that only confirms a word in an input method is not meant for us.
		if (e.isComposing) return false;
		if (nodeOf(e)?.instanceOf(HTMLTextAreaElement)) {
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				this.submitTyped();
				return true;
			}
			if (e.key !== "Escape") return false;
			// First out of the input line, then out of the conversation.
			this.input.blur();
			this.host.focus();
			return true;
		}
		if (e.key === "Escape") {
			this.host.close();
			return true;
		}
		if ((e.key !== " " && e.key !== "Enter") || e.repeat) return false;
		// A focused button does its own thing on Enter and Space.
		if ((nodeOf(e) as Element | null)?.closest?.("button, a")) return false;
		if (this.phase === "speaking") this.skipSpeech();
		else if (this.phase === "between" && !this.free) this.say(NEXT);
		else return false;
		e.preventDefault();
		return true;
	}

	// ── Rendering ────────────────────────────────────────────────────────

	/** The same head as in a conversation, with the progress and a way back. */
	private renderTop(page: HTMLElement) {
		const top = page.createDiv("mt-metis-head");
		const home = top.createDiv("mt-metis-home");
		setIcon(home, ORB_ICON);
		if (this.orb) {
			this.orb.set(ORB[this.phase]);
			this.orb.el.removeClass("is-small", "mt-in");
			home.append(this.orb.el);
		}
		top.createDiv({ cls: "mt-metis-name", text: this.explaining ? "Explain" : "Quiz", attr: { id: "mt-metis-name" } });
		const total = this.planned ? this.items.length : this.scope.questions;
		const running = this.phase !== "preparing" && this.phase !== "done" && this.phase !== "failed";
		if (total > 1 && running) top.createDiv({ cls: "mt-quiz-count", text: `${this.index + 1} of ${total}` });
		const icon = (name: string, label: string, onClick: () => void) => {
			const b = top.createDiv({ cls: "clickable-icon mt-metis-icon", attr: { "aria-label": label } });
			setIcon(b, name);
			b.onclick = onClick;
		};
		if (running) icon("undo-2", "End and go back", () => this.host.exit());
		icon("x", "Close (Esc)", () => this.host.close());
	}

	render(page: HTMLElement) {
		if (this.phase === "preparing" || this.phase === "failed") return this.renderStart(page);
		if (this.phase === "done") return this.renderDone(page);

		const item = this.items[this.index];
		const talking = item.turns.some((t) => t.answer);
		this.renderTop(page);

		const thread = page.createDiv({ cls: "mt-talk", attr: { "aria-live": "polite" } });
		thread.toggleClass("is-opening", !talking);
		let settled = false;
		item.turns.forEach((turn, i) => {
			// The open question carries the weight; what it builds on stays readable, the rest steps back.
			const last = item.turns.length - 1;
			const old = this.phase !== "between" && i < last;
			const place = old ? "is-old" : "is-current";
			const key = `${this.index}.${i}`;
			if (turn.question) this.fresh.add(this.host.markdown(thread, turn.question, item.notePath), `${key}q`).addClass("mt-talk-ai", place, ...(i === last && !turn.feedback ? ["is-question"] : []));
			if (turn.answer) this.fresh.add(thread.createDiv({ cls: `mt-talk-me ${place}`, text: turn.answer }), `${key}a`);
			if (turn.feedback) this.words.add(this.host.markdown(thread, turn.feedback, item.notePath), key).addClass("mt-talk-ai", old && i < last - 1 ? "is-old" : "is-current");
			if (turn.verdict === "right") settled = true;
		});
		if (this.phase === "thinking") this.fresh.add(thinkingRow(thread, this.orb, "Thinking"), `${this.index}.${item.turns.length}w`);
		// What to keep from this idea, once the conversation about it is over.
		if (this.phase === "between" && !this.free) {
			const keep = thread.createDiv("mt-talk-keep");
			if (settled) setIcon(keep.createSpan({ attr: { "aria-label": "Got it" } }), "check");
			keep.createDiv({ text: item.takeaway || (settled ? "Got it" : "We will look at this again.") });
		}
		// The picture shows the answer, so it waits until there has been one.
		if (item.figure || item.image) {
			if (item.shown || settled || this.phase === "between") thread.append(this.fresh.add((item.figure ??= notePicture(item.image!, item.title)), `${this.index}p`));
		}
		if (item.drawing) thread.createDiv({ cls: "mt-talk-sources", text: item.drawing === "busy" ? "Metis is drawing a picture …" : "Metis can't draw this well enough." });
		if (this.phase === "between") {
			const link = thread.createEl("a", { cls: "mt-talk-note", text: `Open note “${item.title}”` });
			link.onclick = (e) => {
				e.preventDefault();
				this.host.openNote(item.notePath);
			};
		}
		page.append(this.dock);
		this.renderDock();
	}

	/** The replies to tap and the input line. */
	private renderDock() {
		const { phase, chips, action, input } = this;
		const busy = phase === "thinking";
		const answers = this.items[this.index]?.turns.filter((t) => t.answer).length ?? 0;

		chips.empty();
		chips.toggleClass("is-hidden", busy);
		const replies = this.free
			? [EXAMPLE, FINISH]
			: this.explaining
			? [DONT_KNOW]
			: phase === "between"
				? [EXAMPLE, NEXT]
				: answers
					? [HINT, EXPLAIN, EXAMPLE, NEXT]
					: [HINT, EXPLAIN, NEXT];
		const now = this.items[this.index];
		// Before the first answer a picture would give it away.
		if (now && answers && !now.drawing && !pictured(now, phase)) replies.splice(replies.includes(NEXT) || replies.includes(FINISH) ? replies.length - 1 : replies.length, 0, SHOW);
		for (const text of replies) {
			// Moving on is not an answer, so it stands apart on the right.
			const chip = chips.createEl("button", { cls: text === NEXT || text === FINISH ? "is-next" : "", attr: { type: "button" } });
			chip.createSpan({ text });
			if (text === NEXT) setIcon(chip.createSpan("mt-talk-arrow"), "arrow-right");
			chip.disabled = busy;
			chip.onclick = () => (text === SHOW && now ? this.show(now) : this.say(text === FINISH ? NEXT : text));
		}

		if (input.value !== this.typed) input.value = this.typed;
		input.placeholder = busy ? "One moment …" : phase === "waiting" && this.message ? this.message : this.free ? "Keep talking with Metis" : "Answer, or ask something yourself";
		this.composer.toggleClass("is-busy", busy);
		action.empty();
		const button = (icon: string, label: string, onClick: () => void, cls = "") => {
			const b = action.createEl("button", { cls, attr: { type: "button", "aria-label": label } });
			setIcon(b, icon);
			b.onclick = onClick;
		};
		if (busy) return;
		if (this.typed.trim()) button("arrow-up", "Send (Enter)", () => this.submitTyped(), "is-main");
		else if (phase === "speaking" && this.settings.readAloud) button("square", "Stop reading aloud (Space)", () => this.skipSpeech(), "is-stop");
	}

	/** After explaining: how it went, what is still missing, and the way back to the note. */
	private renderExplained(page: HTMLElement) {
		const item = this.items[0];
		page.createEl("h1", { cls: "mt-title", text: "Explanation finished" });
		if (!item) return;
		const said = item.review ?? [...item.turns].reverse().find((t) => t.feedback)?.feedback;
		if (item.verdict) {
			const verdict = { right: "Understood", partly: "Partly understood", wrong: "Not understood yet" }[item.verdict];
			page.createEl("p", { cls: "mt-facts", text: `${item.title} · ${verdict}` });
		}
		if (said) page.createEl("p", { text: said });
		if (item.gaps.length) {
			page.createDiv({ cls: "mt-section", text: "What is still missing" });
			const list = page.createEl("ul", { cls: "mt-gaps" });
			for (const gap of item.gaps) list.createEl("li", { text: gap });
		}
		const row = page.createDiv("mt-actions");
		const open = new ButtonComponent(row)
			.setButtonText("Open note")
			.setCta()
			.onClick(() => {
				this.host.openNote(item.notePath);
			});
		new ButtonComponent(row).setButtonText("Explain again").onClick(() => this.host.restart(this.scope.request));
		new ButtonComponent(row).setButtonText("Done").onClick(() => this.host.exit());
		window.setTimeout(() => open.buttonEl.focus(), 50);
	}

	private renderStart(page: HTMLElement) {
		page.addClass("is-calm");
		this.renderTop(page);
		if (this.phase === "failed") {
			this.host.markdown(page, `> [!failure] The quiz could not start\n> ${this.message}`);
			const row = page.createDiv("mt-actions");
			new ButtonComponent(row).setButtonText("Try again").setCta().onClick(() => this.host.restart(this.scope.request));
			new ButtonComponent(row).setButtonText("Done").onClick(() => this.host.exit());
			return;
		}
		const n = this.scope.questions;
		page.createEl("p", {
			cls: "mt-talk-welcome",
			text: this.explaining
				? "Explain a note to me in your own words. Then we talk about it."
				: n === 1 ? "We go through one idea from your notes." : `We go through ${n} ideas from your notes, one after the other.`,
		});
		page.createEl("p", { cls: "mt-hint", text: "You can ask something yourself at any time." });
	}

	private renderDone(page: HTMLElement) {
		page.addClass("is-calm");
		this.renderTop(page);
		if (this.explaining) return this.renderExplained(page);
		page.createEl("p", { cls: "mt-talk-welcome", text: this.summary() });
		if (this.items.some((i) => i.verdict && i.verdict !== "right")) page.createEl("p", { cls: "mt-hint", text: "What is still shaky comes first in the next quiz about your notes." });

		const list = page.createDiv("mt-talk-list");
		for (const item of this.items) {
			const row = list.createEl("button", { cls: "mt-talk-item", attr: { type: "button", "aria-label": `${item.title}, open note` } });
			const icon = row.createSpan(`mt-talk-state${item.verdict === "right" ? " is-settled" : ""}`);
			if (item.verdict === "right") setIcon(icon, "check");
			const text = row.createDiv();
			text.createDiv({ text: item.title });
			const open = item.takeaway ?? "Not discussed yet";
			text.createDiv({ cls: "mt-hint", text: open });
			row.onclick = () => this.host.openNote(item.notePath);
		}

		const row = page.createDiv("mt-actions");
		const back = new ButtonComponent(row)
			.setButtonText("Done")
			.setCta()
			.onClick(() => this.host.exit());
		new ButtonComponent(row).setButtonText("More ideas").onClick(() => this.host.restart(this.scope.request));
		window.setTimeout(() => back.buttonEl.focus(), 50);
	}
}

/** The picture is on screen already. */
const pictured = (item: Item, phase: Phase) => !!item.shown || (!!(item.image || item.figure) && (phase === "between" || item.turns.some((t) => t.verdict === "right")));
