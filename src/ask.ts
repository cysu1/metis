import { Notice, TFile, setIcon } from "obsidian";
import { describeError, type ClaudeClient } from "./claude";
import type { TalkHost } from "./quiz";
import type MetisPlugin from "./main";
import type { NoteImage } from "./main";
import { ORB_ICON, thinkingRow, VoiceOrb, type OrbState } from "./orb";
import { Entrances, Words } from "./motion";
import { TOUCH, nodeOf } from "./platform";
import { drawPicture, notePicture } from "./picture";
import { HELPLINES, inDanger } from "./safety";
import { AnswerParser, rankNotes } from "./search";
import { wantsDrawing } from "./talk";

/** Exchanges Claude still sees of the conversation. */
const MEMORY = 8;
const STARTERS = 3;
const NOTE_STARTERS = ["What is unclear here?", "Give me an example", "What is this connected with?"];

interface Exchange {
	question: string;
	answer: string;
	sources: TFile[];
	next: string[];
	/** Built once and moved between renders, so a GIF doesn't restart. */
	pictures: HTMLElement[];
	drawing?: "busy" | "none";
	/** What a drawing would have to show. A drawing costs a second request, so it waits for the button. */
	wish?: string;
	failed?: boolean;
	/** The result of a fact check; there is nothing in it to draw. */
	check?: boolean;
	/** Someone may need a person right now: shows who helps. */
	danger?: boolean;
}

/** Something to do instead of a question to ask. */
export interface Action {
	label: string;
	icon: string;
	run: () => void;
}

type Phase = "idle" | "thinking" | "answering";

const ORB: Record<Phase, OrbState> = { idle: "idle", thinking: "think", answering: "speak" };

/** The panel over any view: what is open there, and what of it Metis gets to see. */
export interface Surroundings {
	/** The open note, when it may go along. */
	file(): TFile | undefined;
	/** The open note, when it was switched off: then the search must not bring it in either. */
	hidden?(): TFile | undefined;
	/** Everything else that goes along with this question. */
	read(question: string): Promise<{ title: string; text: string }[]>;
	starters(): string[];
	/** What Metis can do with what is open, e.g. quiz the person. */
	actions?(): Action[];
	/** Says in the empty line what a question would be about. */
	hint(): string;
	/** One switch for each thing Metis could see. */
	renderPlaces(row: HTMLElement): void;
	canInsert(): boolean;
	insert(text: string): void;
	/** Shows who answers, and lets the person choose someone else. */
	renderModel(head: HTMLElement): void;
	/** Starts over. */
	fresh(): void;
	/** It is the board of connections: no way to another board, and nobody is quizzed there. */
	board?: boolean;
	/** Something else is in front since the last question, so its suggestions count again. */
	turned?(): boolean;
}

/** What a conversation starts from. */
export interface AskAbout {
	file?: TFile;
	/** Asked from anywhere in Obsidian, about whatever is open. */
	here?: Surroundings;
}

/**
 * A conversation in which the person asks. Metis answers from their notes and adds what is missing.
 */
export class Ask {
	private talk: Exchange[] = [];
	private fresh = new Entrances();
	private words = new Words();
	private phase: Phase = "idle";
	private typed = "";
	private message = "";
	private ended = false;
	private starters: TFile[] = [];
	private orb: VoiceOrb | null = null;
	private dock = createDiv("mt-talk-dock");
	private chips = this.dock.createDiv("mt-talk-chips");
	private places = this.dock.createDiv({ cls: "mt-here" });
	private composer = this.dock.createDiv("mt-talk-composer");
	private input = this.composer.createEl("textarea", { attr: { rows: "1" } });
	private action = this.composer.createDiv("mt-talk-action");

	constructor(
		private plugin: MetisPlugin,
		private client: ClaudeClient,
		private about: AskAbout,
		private host: TalkHost,
	) {
		client.warm(about.here ? "assist" : "ask");
		if (about.here) {
			// What goes along stands in the line itself, below what is written, like something attached to it.
			this.composer.addClass("is-tall");
			this.composer.createDiv("mt-talk-line").append(this.places, this.action);
		}
		this.composer.onclick = (e) => e.target === this.composer && this.input.focus();
		this.input.oninput = () => {
			const had = !!this.typed.trim();
			this.typed = this.input.value;
			if (had !== !!this.typed.trim()) this.renderDock();
		};
		if (plugin.data.settings.animation) this.orb = new VoiceOrb(() => null);
		// Short titles make good first questions; a blank line is the hardest one to fill.
		this.starters = this.files()
			.filter((f) => f.basename.length <= 32)
			.map((f) => ({ f, r: Math.random() }))
			.sort((a, b) => a.r - b.r)
			.slice(0, STARTERS)
			.map((x) => x.f);
	}

	start() {
		// On the phone the keyboard would cover half the page before anything was read.
		if (!TOUCH) window.setTimeout(() => !this.ended && this.input.focus({ preventScroll: true }), 50);
	}

	/** The panel was closed: the form rests, but an answer on its way still comes. */
	away() {
		this.orb?.hold();
	}

	back() {
		this.orb?.resume();
	}

	/** Another note or view is open now, or something was switched on or off. */
	moved() {
		if (!this.ended) this.renderDock();
	}

	get talking(): boolean {
		return this.talk.length > 0;
	}

	get working(): boolean {
		return this.busy;
	}

	dispose() {
		this.ended = true;
		this.orb?.close();
		this.client.cancel();
	}

	private files(): TFile[] {
		const files = this.plugin.eligibleFiles();
		// The note it was opened on always counts, also one that is left out of learning.
		const { file } = this.about;
		return file && !files.includes(file) ? [file, ...files] : files;
	}

	private get busy(): boolean {
		return this.phase === "thinking" || this.phase === "answering";
	}

	private set(phase: Phase) {
		if (this.ended) return;
		this.phase = phase;
		this.host.render();
	}

	// ── Asking ───────────────────────────────────────────────────────────

	private async ask(question: string) {
		question = question.trim();
		if (!question || this.busy || this.ended) return;
		const { here } = this.about;
		// What is open now counts, not what was open when the conversation began.
		if (here) this.about.file = here.file();
		this.message = "";
		const history = this.talk.filter((t) => !t.failed).slice(-MEMORY).map((t) => ({ question: t.question, answer: t.answer }));
		const before = this.talk.at(-1);
		const now: Exchange = { question, answer: "", sources: [], next: [], pictures: [], danger: inDanger(question) };
		this.talk.push(now);
		this.set("thinking");

		const parser = new AnswerParser(() => {
			if (this.ended) return;
			now.answer = parser.shown;
			this.set("answering");
		});
		try {
			const notes = await this.find(question, before?.sources ?? []);
			if (this.ended) return;
			await this.client.answer(
				{ around: here ? await here.read(question) : undefined, unasked: here?.board, question, open: this.about.file?.basename, history, notes: notes.map((n) => ({ title: n.file.basename, content: n.body.slice(0, n.file === this.about.file ? this.client.budget.about : this.client.budget.note), images: n.images.map((m) => (m.section ? `${m.label} (under “${m.section}”)` : m.label)) })) },
				(d) => parser.feed(d),
			);
			const result = parser.finish();
			now.answer = result.answer;
			// A suggested reply must never put giving up into their mouth.
			now.next = here ? result.next.filter((q) => !inDanger(q)) : result.next;
			now.sources = result.notes.map((i) => notes[i - 1]?.file).filter((f): f is TFile => !!f);
			for (const { note, image } of result.images) {
				const n = notes[note - 1];
				const found = n?.images[image - 1];
				if (found) now.pictures.push(notePicture(found, n.file.basename));
			}
			now.wish = result.draw || undefined;
			// Whoever asks for a drawing in so many words has already decided.
			if (now.answer && !now.pictures.length && wantsDrawing(question)) void this.draw(now);
			if (!now.answer) throw new Error("Metis gave no answer.");
		} catch (err) {
			if (this.ended) return;
			// A half answer stays readable; without one, the question goes back into the line.
			now.failed = true;
			this.message = describeError(err);
			if (!now.answer && now.danger) now.answer = "Metis can't answer right now. Please talk to a person.";
			else if (!now.answer) {
				this.talk.pop();
				if (!this.typed.trim()) this.typed = question;
			}
			new Notice(`Metis: ${this.message}`, 8000);
		}
		this.set("idle");
	}

	private checking = false;

	/** Claude checks a note's claims with a web search. Questions about the result come after. */
	async factCheck(file: TFile) {
		if (this.busy) return void new Notice("Metis is still answering. Try again in a moment.");
		const now: Exchange = { question: `Is what “${file.basename}” says correct?`, answer: "", sources: [file], next: [], pictures: [], check: true };
		this.about.file = file;
		this.talk.push(now);
		this.checking = true;
		this.set("thinking");
		try {
			now.answer = await this.client.factCheck(file.basename, await this.plugin.noteBody(file));
		} catch (err) {
			now.failed = true;
			now.answer = `The check did not work: ${describeError(err)}`;
		}
		this.checking = false;
		this.set("idle");
	}

	/** Draws in the background, so the conversation can go on meanwhile. */
	private async draw(to: Exchange) {
		if (to.drawing === "busy") return;
		to.drawing = "busy";
		if (!this.busy) this.host.render();
		let picture: HTMLElement | null = null;
		try {
			const [source] = to.sources;
			picture = await drawPicture(this.client, { title: to.question, note: source ? (await this.plugin.noteBody(source)).slice(0, this.client.budget.note) : "", explanation: to.answer, wish: to.wish });
		} catch (err) {
			if (!this.ended) new Notice(`Metis: ${describeError(err)}`, 8000);
		}
		if (this.ended) return;
		to.drawing = picture ? undefined : "none";
		if (picture) to.pictures.push(picture);
		this.host.render();
	}

	/** The notes that fit the question; what was just talked about stays in reach. */
	private async find(question: string, last: TFile[]): Promise<{ file: TFile; body: string; images: NoteImage[] }[]> {
		const hidden = this.about.here?.hidden?.();
		const notes = await Promise.all(this.files().filter((f) => f !== hidden).map(async (file) => ({ file, body: await this.plugin.noteBody(file) })));
		const { file: open } = this.about;
		const links = this.plugin.app.metadataCache.resolvedLinks;
		const near = (f: TFile) => !!open && (!!links[open.path]?.[f.path] || !!links[f.path]?.[open.path]);
		const ranked = rankNotes(
			question,
			notes.map((n) => ({
				title: n.file.basename,
				body: n.body,
				boost: (n.file === open ? 1000 : near(n.file) ? 2.5 : 0) + (last.includes(n.file) ? 3 : 0),
			})),
			this.client.budget.notes,
		);
		return Promise.all(ranked.map(async (i) => ({ ...notes[i], images: await this.plugin.noteImages(notes[i].file) })));
	}

	private submit() {
		const text = this.typed;
		if (!text.trim() || this.busy) return;
		this.typed = this.input.value = "";
		void this.ask(text);
	}

	/** Returns true when the key was handled. */
	onKey(e: KeyboardEvent): boolean {
		if (e.isComposing) return false;
		if (nodeOf(e)?.instanceOf(HTMLTextAreaElement)) {
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				this.submit();
				return true;
			}
			if (e.key !== "Escape") return false;
			this.input.blur();
			this.host.focus();
			return true;
		}
		if (e.key === "Escape") {
			this.host.close();
			return true;
		}
		return false;
	}

	// ── Rendering ────────────────────────────────────────────────────────

	render(page: HTMLElement) {
		const talking = this.talk.length > 0;
		const { here } = this.about;
		const top = page.createDiv(here ? "mt-metis-head" : "mt-talk-top");
		if (here) {
			// The form is at home beside its name, except while it thinks where the answer will stand.
			const home = top.createDiv("mt-metis-home");
			// While the form thinks below, its drawing keeps the place.
			setIcon(home, ORB_ICON);
			if (this.orb) {
				this.orb.set(ORB[this.phase]);
				this.orb.el.removeClass("is-small", "mt-in");
				home.append(this.orb.el);
			}
			top.createDiv({ cls: "mt-metis-name", text: "Metis", attr: { id: "mt-metis-name" } });
			here.renderModel(top);
			if (talking) {
				const again = top.createDiv({ cls: "clickable-icon mt-metis-icon", attr: { "aria-label": "New conversation" } });
				setIcon(again, "square-pen");
				again.onclick = () => here.fresh();
			}
		}
		const close = top.createDiv({ cls: `clickable-icon ${here ? "mt-metis-icon" : "mt-talk-close"}`, attr: { "aria-label": "Close (Esc)" } });
		setIcon(close, "x");
		close.onclick = () => this.host.close();
		// It opens the conversation in the middle; after that it thinks where the answer will appear.
		if (this.orb && !here && !talking) {
			this.orb.set(ORB[this.phase]);
			top.append(this.orb.el);
			this.orb.el.removeClass("is-small");
		}

		const thread = page.createDiv({ cls: "mt-talk", attr: { "aria-live": "polite" } });
		thread.toggleClass("is-opening", !talking);
		if (!talking && !here) {
			const { file } = this.about;
			thread.createDiv({ cls: "mt-talk-name", text: "Metis" });
			thread.createDiv({ cls: "mt-talk-ai", text: file ? `What do you want to know about “${file.basename}”?` : "What do you want to know?" });
			if (!this.plugin.local && file && !this.plugin.isEligible(file)) thread.createDiv({ cls: "mt-talk-sources", text: "This note is excluded from learning. If you ask here, it still goes to Claude." });
		}
		this.talk.forEach((t, i) => {
			const place = i < this.talk.length - 1 ? "is-old" : "is-current";
			this.fresh.add(thread.createDiv({ cls: `mt-talk-me ${place}`, text: t.question }), `${i}q`);
			if (t.danger) this.renderHelp(thread, i);
			if (t.answer) {
				const answer = this.words.add(this.host.markdown(thread, t.answer), `${i}`);
				answer.addClass("mt-talk-ai", place);
			} else if (this.phase === "thinking" && place === "is-current")
				this.fresh.add(thinkingRow(thread, this.orb, this.checking ? "Checking the claims on the web, about a minute" : "Thinking"), `${i}w`);
			t.pictures.forEach((p, j) => thread.append(this.fresh.add(p, `${i}p${j}`)));
			if (t.drawing === "busy") this.fresh.add(thinkingRow(thread, this.phase === "idle" && t === this.talk.at(-1) ? this.orb : null, "Drawing"), `${i}d`);
			else if (t.drawing) thread.createDiv({ cls: "mt-talk-sources", text: "Metis can't draw this well enough." });
			if (here && place === "is-current" && t.answer && !t.danger && !this.busy) this.renderActs(thread, t.answer, here, i);
			if (!t.sources.length) return;
			const from = thread.createDiv("mt-talk-sources");
			from.createSpan({ text: t.sources.length === 1 ? "From your note " : "From your notes " });
			t.sources.forEach((f, j) => {
				if (j) from.createSpan({ text: ", " });
				const a = from.createEl("a", { cls: "mt-talk-note", text: f.basename, href: "#" });
				a.onclick = (e) => {
					e.preventDefault();
					this.host.openNote(f.path);
				};
			});
		});
		// In the panel, what could come next belongs to the answer and scrolls with it.
		if (here) thread.append(talking && !this.busy ? this.fresh.add(this.chips, `${this.talk.length}n`) : this.chips);
		page.append(this.dock);
		this.renderDock();
	}

	/** Doesn't wait for the answer and stays, whatever it says. */
	private renderHelp(thread: HTMLElement, i: number) {
		const box = this.fresh.add(thread.createDiv({ cls: "mt-help", attr: { role: "alert" } }), `${i}h`);
		box.createDiv({ cls: "mt-help-title", text: "Please bring in a person now" });
		box.createDiv({ text: "If you or someone else is in danger, call your local emergency number." });
		const line = box.createDiv({ text: "To talk to someone, day or night: " });
		line.createEl("a", { text: "findahelpline.com", href: HELPLINES });
	}

	/** Whether an answer can become a board. */
	private connects(t: Exchange | undefined): t is Exchange {
		return !!t?.answer && !t.failed && !t.check && !t.danger && !this.about.here?.board;
	}
	private connect(t: Exchange) {
		void this.plugin.openBoard({ question: t.question, answer: t.answer });
	}

	/** Metis never writes into a note by itself; this is the person's own click. */
	private renderActs(thread: HTMLElement, answer: string, here: Surroundings, i: number) {
		const row = this.fresh.add(thread.createDiv("mt-talk-acts"), `${i}a`);
		const act = (icon: string, label: string, onClick: () => void) => {
			const b = row.createEl("button", { attr: { type: "button" } });
			setIcon(b, icon);
			b.createSpan({ text: label });
			b.onclick = onClick;
		};
		if (this.connects(this.talk[i])) act("waypoints", "Show connections", () => this.connect(this.talk[i]));
		if (here.canInsert()) act("file-input", "Insert into note", () => here.insert(answer));
		act("copy", "Copy", () => void navigator.clipboard.writeText(answer).then(() => new Notice("Copied.")));
	}

	private renderDock() {
		const { chips, busy } = this;
		const last = this.talk.at(-1);
		chips.empty();
		chips.toggleClass("is-hidden", busy);
		const chip = (text: string, onClick: () => void, next = false, icon = "corner-down-right") => {
			const b = chips.createEl("button", { cls: next ? "is-next" : "", attr: { type: "button" } });
			if (this.about.here) setIcon(b.createSpan("mt-row-icon"), icon);
			b.createSpan({ text });
			if (next && !this.about.here) setIcon(b.createSpan("mt-talk-arrow"), "arrow-right");
			b.disabled = busy;
			b.onclick = onClick;
		};
		const { here } = this.about;
		this.places.empty();
		here?.renderPlaces(this.places);
		const about = here?.starters() ?? [];
		// Learning comes first: being asked shows more than reading an answer.
		if (!last) for (const { label, icon, run } of here?.actions?.() ?? []) chip(label, run, false, icon);
		if (!last && here?.board && !about.length) return this.renderLine();
		if ((!last || here?.turned?.()) && about.length) for (const q of about) chip(q, () => void this.ask(q));
		else if (!last && this.about.file) for (const q of NOTE_STARTERS) chip(q, () => void this.ask(q));
		else if (!last) for (const f of this.starters) chip(f.basename, () => void this.ask(`Explain “${f.basename}” to me`));
		else if (!last.danger) {
			if (!here && this.connects(last)) chip("Show connections", () => this.connect(last));
			const [source] = last.sources;
			// About a note there is a real quiz, so the small one inside the conversation gives way to it.
			for (const q of last.next) if (!(here?.board || source) || !/\bquiz\b/i.test(q)) chip(q, () => void this.ask(q));
			if ((!here || last.wish) && !last.pictures.length && !last.drawing && !last.failed && !last.check) chip("Draw a picture", () => void this.draw(last));
			if (source && !here?.board) chip("Quiz me", () => this.host.restart({ file: source }), true, "message-circle-question");
		}
		this.renderLine();
	}

	private renderLine() {
		const { action, input, busy } = this;
		const { here } = this.about;
		const last = this.talk.at(-1);
		if (input.value !== this.typed) input.value = this.typed;
		input.placeholder = this.message || (last ? "Keep asking" : here ? here.hint() : "Ask Metis");
		this.composer.toggleClass("is-busy", busy);
		action.empty();
		if (busy) return;
		const button = (icon: string, label: string, onClick: () => void, cls = "") => {
			const b = action.createEl("button", { cls, attr: { type: "button", "aria-label": label } });
			setIcon(b, icon);
			b.onclick = onClick;
		};
		if (this.typed.trim()) button("arrow-up", "Send (Enter)", () => this.submit(), "is-main");
	}
}
