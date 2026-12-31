/**
 * The board of connections: one topic in the middle, what it is connected with around it, and beside it why,
 * together with a conversation with Metis about all of it. It writes nothing into the vault and keeps nothing:
 * closing the tab is the end of it.
 */
import { Component, ItemView, MarkdownRenderer, Notice, setIcon, type TFile, type WorkspaceLeaf } from "obsidian";
import { Ask, type Surroundings } from "./ask";
import { describeError, type ClaudeClient } from "./claude";
import { fit, place, word, type Found, type Spot } from "./graph";
import type MetisPlugin from "./main";
import { thinkingRow } from "./orb";
import { rankNotes } from "./search";

export const BOARD_VIEW = "metis-connections";
export const BOARD_ICON = "waypoints";

/** Notes that only collect links say nothing about how things are connected. */
const MAPS = /(^|\/)(\d+_)?maps\/[^/]+\.md$/i;
const FIRST_COUNT = 6;
const MORE_COUNT = 5;

/** What a board starts from: a note, or a question with its answer. */
export type BoardAbout = { file: TFile } | { question: string; answer: string };

interface Topic {
	title: string;
	what: string;
	file?: TFile;
	spot: Spot;
	/** Metis is looking for what it is connected with. */
	busy?: boolean;
	/** Its connections are on the board. */
	open?: boolean;
	problem?: string;
	el?: HTMLButtonElement;
}

interface Line {
	from: Topic;
	to: Topic;
	relation: string;
	why: string;
	/** Where its word stands. */
	word?: Spot;
	path?: SVGLineElement;
	el?: HTMLButtonElement;
}

function button(parent: HTMLElement, label: string, onClick: () => void, primary = false) {
	parent.createEl("button", { cls: primary ? "mod-cta" : "", text: label, attr: { type: "button" } }).onclick = onClick;
}

type Chosen = Topic | Line;
const isLine = (c: Chosen): c is Line => "relation" in c;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class BoardView extends ItemView implements Surroundings {
	navigation = false;
	private topics: Topic[] = [];
	private lines: Line[] = [];
	private chosen: Chosen | null = null;
	/** What was chosen when Metis was last asked. */
	private asked: Chosen | null = null;
	private about: BoardAbout | null = null;
	private clients = new Set<ClaudeClient>();
	private closed = false;

	private stage!: HTMLElement;
	private layer!: HTMLElement;
	private svg!: SVGSVGElement;
	private side!: HTMLElement;
	private detail!: HTMLElement;
	private talk!: HTMLElement;
	private at = { x: 0, y: 0, k: 1 };
	/** Moved by hand: the board then stays where it was put. */
	private held = false;

	private ask: Ask | null = null;
	private md: Component | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: MetisPlugin,
	) {
		super(leaf);
	}

	getViewType() {
		return BOARD_VIEW;
	}
	getDisplayText() {
		return this.topics[0] ? `Connections: ${this.topics[0].title}` : "Connections";
	}
	getIcon() {
		return BOARD_ICON;
	}

	async onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("mt-view", "mt-board");
		this.stage = contentEl.createDiv("mt-board-stage");
		this.layer = this.stage.createDiv("mt-board-layer");
		this.svg = this.layer.createSvg("svg", { attr: { "aria-hidden": "true" } });
		this.legend();
		this.tools();
		this.side = contentEl.createDiv("mt-board-side mt-metis");
		this.detail = this.side.createDiv({ cls: "mt-board-detail", attr: { "aria-live": "polite" } });
		this.talk = this.side.createDiv("mt-board-talk");
		this.registerDomEvent(this.talk, "keydown", (e) => {
			this.ask?.onKey(e);
			// Single letters could be shortcuts elsewhere.
			if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
		});
		this.moving();
		const size = new ResizeObserver(() => !this.held && this.whole(false));
		size.observe(this.stage);
		this.register(() => size.disconnect());
	}

	async onClose() {
		this.closed = true;
		for (const c of this.clients) c.cancel();
		this.ask?.dispose();
		this.ask = null;
	}

	/** Begins the board. */
	begin(about: BoardAbout) {
		this.about = about;
		const file = "file" in about ? about.file : undefined;
		const centre: Topic = { title: file?.basename ?? ("question" in about ? about.question : ""), what: "", file, spot: { x: 0, y: 0 } };
		this.topics = [centre];
		this.choose(centre);
		this.whole(false);
		this.converse();
		void this.look(centre);
	}

	/** Starts the conversation, or starts it over. */
	private converse() {
		this.ask?.dispose();
		this.ask = this.asked = null;
		this.talk.empty();
		const client = this.plugin.ai();
		if (!client) return;
		const ask: Ask = new Ask(this.plugin, client, { here: this }, {
			render: () => this.ask === ask && this.renderTalk(),
			markdown: (parent, text, sourcePath = "") => {
				const el = parent.createDiv("markdown-rendered");
				void MarkdownRenderer.render(this.app, text, el, sourcePath, this.md!);
				return el;
			},
			openNote: (path) => {
				const note = this.app.vault.getFileByPath(path);
				if (note) void this.openNote(note);
				else new Notice("This note no longer exists.");
			},
			exit: () => this.focusBoard(),
			close: () => this.focusBoard(),
			restart: (request) => void this.plugin.startQuiz(request),
			focus: () => this.focusBoard(),
		});
		this.ask = ask;
		this.renderTalk();
	}

	private focusBoard() {
		const c = this.chosen;
		(c?.el ?? this.topics[0]?.el)?.focus({ preventScroll: true });
	}

	// ── Finding connections ──────────────────────────────────────────────

	private linked(a?: TFile, b?: TFile): boolean {
		const links = this.app.metadataCache.resolvedLinks;
		return !!a && !!b && (!!links[a.path]?.[b.path] || !!links[b.path]?.[a.path]);
	}

	/** Has Metis look for what a topic is connected with; each one appears as soon as it is written. */
	private async look(topic: Topic) {
		if (topic.busy || topic.open) return;
		const client = this.plugin.ai();
		if (!client) {
			topic.problem = "Metis can't answer here right now.";
			return this.draw();
		}
		topic.busy = true;
		topic.problem = undefined;
		this.clients.add(client);
		this.draw();
		const centre = topic === this.topics[0];
		const question = centre && this.about && "question" in this.about ? this.about : null;
		let count = 0;
		try {
			const body = topic.file ? await this.plugin.noteBody(topic.file) : "";
			const text = question ? `<question>${question.question}</question>\n<answer>${question.answer}</answer>` : body.slice(0, client.budget.about) || topic.what;
			const notes = await this.candidates(topic, `${topic.title} ${question ? question.answer : `${topic.what} ${body.slice(0, 500)}`}`, client);
			if (this.closed) return;
			await client.connect(
				{
					title: topic.title,
					text,
					asked: !!question,
					notes: notes.map((n) => ({ title: n.file.basename, text: n.body.slice(0, client.reach.note), linked: this.linked(topic.file, n.file), onBoard: this.topics.some((t) => t.file === n.file) })),
					board: this.topics.filter((t) => !t.file && t !== topic).map((t) => t.title),
					count: centre ? FIRST_COUNT : MORE_COUNT,
					// Small models on this computer make connections up when nothing holds them.
					fresh: !this.plugin.local,
				},
				(t) => {
					if (this.closed) return;
					if (question) {
						topic.title = t.title;
						// Small models name any note here, and the topic would then be mistaken for it.
						if (!this.plugin.local) topic.file ??= notes[t.note - 1]?.file;
						(this.leaf as WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.();
					}
					topic.what ||= t.what;
					this.draw();
				},
				(f) => {
					if (this.closed || count >= (centre ? FIRST_COUNT : MORE_COUNT) + 1) return;
					if (this.add(topic, f, f.note ? notes[f.note - 1]?.file : undefined)) count++;
				},
			);
			if (count) topic.open = true;
			else topic.problem = "Metis finds nothing right now that is really connected with this.";
		} catch (err) {
			// What is already there stays.
			if (count) topic.open = true;
			topic.problem = count ? undefined : describeError(err);
			if (count && !this.closed) new Notice(`Metis: ${describeError(err)}`, 8000);
		}
		this.clients.delete(client);
		topic.busy = false;
		if (this.closed) return;
		this.draw();
		// Now there is something to ask about.
		this.ask?.moved();
	}

	/** The notes that may be connected: what the person linked first, then what the words say. */
	private async candidates(topic: Topic, words: string, client: ClaudeClient) {
		const files = this.plugin.eligibleFiles().filter((f) => f !== topic.file && !MAPS.test(f.path));
		const notes = await Promise.all(files.map(async (file) => ({ file, body: await this.plugin.noteBody(file) })));
		const ranked = rankNotes(words, notes.map((n) => ({ title: n.file.basename, body: n.body, boost: this.linked(topic.file, n.file) ? 1000 : 0 })), client.reach.notes);
		return ranked.map((i) => notes[i]);
	}

	/** Puts one connection on the board; false when it is nothing new. */
	private add(from: Topic, f: Found, note?: TFile): boolean {
		// A number that belongs to no note, or a new topic where only notes were asked for.
		if ((f.note && !note) || (!f.note && this.plugin.local)) return false;
		// Small models put the number of one note to the name of something else; the reason would then belong to neither.
		if (note && this.plugin.local) {
			const [x, y] = [note.basename.toLowerCase(), f.title.trim().toLowerCase()];
			if (!x.includes(y) && !y.includes(x)) return false;
		}
		// A "new" topic may have a note after all.
		const file = note ?? this.plugin.eligibleFiles().find((n) => same(n.basename, f.title));
		let to = this.topics.find((t) => (file && t.file === file) || same(t.title, f.title));
		if (to === from || (to && this.lines.some((l) => (l.from === from && l.to === to) || (l.to === from && l.from === to)))) return false;
		if (!to) {
			const spot = place(from.spot, this.topics.map((t) => t.spot), this.lines.map((l) => [l.from.spot, l.to.spot]));
			to = { title: file?.basename ?? f.title, what: f.what, file, spot };
			this.topics.push(to);
		}
		this.lines.push({ from, to, relation: f.relation, why: f.why });
		this.draw();
		this.whole();
		return true;
	}

	// ── The board ────────────────────────────────────────────────────────

	private choose(c: Chosen) {
		this.chosen = c;
		this.draw();
		this.side.scrollTop = 0;
		this.ask?.moved();
	}

	/** Creates what is new and says of everything how it looks now. Nothing is rebuilt, so the keyboard stays where it is. */
	private draw() {
		const { chosen, layer, svg } = this;
		for (const l of this.lines) {
			if (!l.path || !l.el) {
				l.path = svg.createSvg("line");
				for (const [k, v] of Object.entries({ x1: l.from.spot.x, y1: l.from.spot.y, x2: l.to.spot.x, y2: l.to.spot.y })) l.path.setAttribute(k, String(v));
				l.word = word(l.from.spot, l.to.spot, this.topics.map((t) => t.spot), this.lines.flatMap((o) => o.word ?? []));
				const box = layer.createDiv("mt-board-at is-word");
				box.setCssStyles({ left: `${l.word.x}px`, top: `${l.word.y}px` });
				l.el = box.createEl("button", { cls: "mt-board-word mt-in", text: l.relation, attr: { type: "button" } });
				l.el.onclick = () => this.choose(l);
				l.el.onfocus = () => this.show(l.el!);
			}
			const on = chosen === l;
			const near = !!chosen && chosen !== this.topics[0] && !isLine(chosen) && (l.from === chosen || l.to === chosen);
			l.path.setAttribute("class", [this.linked(l.from.file, l.to.file) ? "" : "is-found", on ? "is-on" : near ? "is-near" : ""].join(" ").trim());
			l.el.setAttrs({ "aria-pressed": String(on), "aria-label": `${l.relation}: ${l.from.title} and ${l.to.title}` });
			l.el.toggleClass("is-on", on);
		}
		this.topics.forEach((t, i) => {
			if (!t.el) {
				const box = layer.createDiv("mt-board-at");
				box.setCssStyles({ left: `${t.spot.x}px`, top: `${t.spot.y}px` });
				t.el = box.createEl("button", { cls: `mt-board-topic mt-in${i ? "" : " is-centre"}`, attr: { type: "button" } });
				t.el.createSpan();
				t.el.onclick = () => this.choose(t);
				t.el.onfocus = () => this.show(t.el!);
			}
			t.el.firstElementChild!.textContent = t.title;
			t.el.toggleClass("is-new", !t.file && i > 0);
			t.el.toggleClass("is-on", chosen === t || (!!chosen && isLine(chosen) && (chosen.from === t || chosen.to === t)));
			t.el.toggleClass("is-busy", !!t.busy);
			t.el.setAttrs({ "aria-pressed": String(chosen === t), "aria-label": `${t.title}${t.file || !i ? "" : ", no note yet"}` });
		});
		this.renderDetail();
	}

	private legend() {
		const box = this.stage.createDiv("mt-board-legend");
		const entry = (cls: string, text: string) => {
			const e = box.createSpan();
			e.createSpan({ cls });
			e.appendText(text);
		};
		entry("is-line", "Linked by you");
		entry("is-line is-found", "Found by Metis");
		if (!this.plugin.local) entry("is-box", "No note yet");
	}

	private tools() {
		const box = this.stage.createDiv("mt-board-tools");
		const tool = (icon: string, label: string, onClick: () => void) => {
			const b = box.createEl("button", { attr: { type: "button", "aria-label": label } });
			setIcon(b, icon);
			b.onclick = onClick;
		};
		tool("minus", "Smaller", () => this.zoom(1 / 1.25));
		tool("plus", "Larger", () => this.zoom(1.25));
		tool("maximize", "Show the whole board", () => this.whole());
	}

	private apply(smooth: boolean) {
		this.layer.toggleClass("is-smooth", smooth);
		this.layer.setCssStyles({ transform: `translate(${this.at.x}px, ${this.at.y}px) scale(${this.at.k})` });
	}

	private whole(smooth = true) {
		const { clientWidth: w, clientHeight: h } = this.stage;
		if (!w || !h || !this.topics.length) return;
		this.held = false;
		this.at = fit(this.topics.map((t) => t.spot), w, h);
		this.apply(smooth);
	}

	/** `x` and `y` from the middle of the stage: what lies there stays there. */
	private zoom(by: number, x = 0, y = 0, smooth = true) {
		const k = Math.min(1.6, Math.max(0.3, this.at.k * by));
		const f = k / this.at.k;
		this.at = { x: x - (x - this.at.x) * f, y: y - (y - this.at.y) * f, k };
		this.held = true;
		this.apply(smooth);
	}

	/** Brings something reached with the keyboard into sight. */
	private show(el: HTMLElement) {
		// The browser may have scrolled the stage to it.
		this.stage.scrollTo(0, 0);
		const a = el.getBoundingClientRect();
		const b = this.stage.getBoundingClientRect();
		const dx = Math.max(0, b.left + 16 - a.left) - Math.max(0, a.right - b.right + 16);
		const dy = Math.max(0, b.top + 16 - a.top) - Math.max(0, a.bottom - b.bottom + 16);
		if (!dx && !dy) return;
		this.at.x += dx;
		this.at.y += dy;
		this.held = true;
		this.apply(true);
	}

	/** Dragging the ground moves the board, two fingers move it too, and pinching makes it larger. */
	private moving() {
		const { stage } = this;
		let from: { x: number; y: number } | null = null;
		this.registerDomEvent(stage, "pointerdown", (e) => {
			if (e.button || (e.target as Element).closest("button")) return;
			from = { x: e.clientX - this.at.x, y: e.clientY - this.at.y };
			stage.setPointerCapture(e.pointerId);
			stage.addClass("is-dragged");
		});
		this.registerDomEvent(stage, "pointermove", (e) => {
			if (!from) return;
			this.at = { ...this.at, x: e.clientX - from.x, y: e.clientY - from.y };
			this.held = true;
			this.apply(false);
		});
		const end = () => {
			from = null;
			stage.removeClass("is-dragged");
		};
		this.registerDomEvent(stage, "pointerup", end);
		this.registerDomEvent(stage, "pointercancel", end);
		this.registerDomEvent(
			stage,
			"wheel",
			(e) => {
				e.preventDefault();
				if (e.ctrlKey || e.metaKey) {
					const b = stage.getBoundingClientRect();
					this.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2, false);
					return;
				}
				this.at = { ...this.at, x: this.at.x - e.deltaX, y: this.at.y - e.deltaY };
				this.held = true;
				this.apply(false);
			},
			{ passive: false },
		);
	}

	// ── Beside it: what was chosen, and why it is connected ──────────────

	private renderDetail() {
		const { detail, chosen } = this;
		if (!chosen) return;
		const active = detail.ownerDocument.activeElement;
		const index = active && detail.contains(active) ? [...detail.querySelectorAll("button")].indexOf(active as HTMLButtonElement) : -1;
		detail.empty();
		if (isLine(chosen)) this.renderLine(detail, chosen);
		else this.renderTopic(detail, chosen);
		if (index >= 0) detail.querySelectorAll("button")[index]?.focus({ preventScroll: true });
	}

	private renderLine(box: HTMLElement, l: Line) {
		box.createDiv({ cls: "mt-board-small", text: l.relation });
		box.createDiv({ cls: "mt-board-title", text: `${l.from.title} and ${l.to.title}`, attr: { role: "heading", "aria-level": "2" } });
		box.createDiv({ cls: "mt-board-text", text: l.why });
		box.createDiv({ cls: "mt-board-small", text: this.linked(l.from.file, l.to.file) ? "You linked these two notes." : "Metis found this connection." });
		const rows = box.createDiv("mt-board-rows");
		for (const t of [l.from, l.to]) this.row(rows, "", t.title, () => this.choose(t));
	}

	private renderTopic(box: HTMLElement, t: Topic) {
		const mine = this.lines.filter((l) => l.from === t || l.to === t);
		// How one got here comes first and in full; what leads on from here follows as a list.
		const here = mine.filter((l) => l.to === t);
		const on = mine.filter((l) => l.from === t);
		box.createDiv({ cls: "mt-board-title", text: t.title, attr: { role: "heading", "aria-level": "2" } });
		if (t.what) box.createDiv({ cls: "mt-board-text", text: t.what });
		for (const l of here) {
			box.createDiv({ cls: "mt-board-small is-why", text: `${l.relation}: ${l.from.title}` });
			box.createDiv({ cls: "mt-board-text", text: l.why });
		}
		if (t.busy) thinkingRow(box, null, "Looking for connections");
		if (t.problem) box.createDiv({ cls: "mt-board-small", text: t.problem, attr: { role: "alert" } });

		const acts = box.createDiv("mt-board-acts");
		if (!t.open && !t.busy) button(acts, t.problem ? "Search again" : "Show related topics", () => void this.look(t), true);
		if (t.file) button(acts, "Open note", () => void this.openNote(t.file!));
		else if (t !== this.topics[0]) button(acts, "Create empty note", () => void this.createNote(t));
		if (!acts.childElementCount) acts.remove();

		if (!on.length) return;
		box.createDiv({ cls: "mt-board-small is-why", text: "Connected with" });
		const rows = box.createDiv("mt-board-rows");
		for (const l of on) this.row(rows, l.relation, l.to.title, () => this.choose(l));
	}

	private row(parent: HTMLElement, small: string, text: string, onClick: () => void) {
		const b = parent.createEl("button", { attr: { type: "button" } });
		b.createSpan({ text });
		if (small) b.createSpan({ cls: "mt-board-small", text: small });
		b.onclick = onClick;
	}

	private async openNote(file: TFile) {
		await this.app.workspace.getLeaf("tab").openFile(file);
	}

	/** Only the title: what stands in it, the person writes. */
	private async createNote(t: Topic) {
		if (t.file) return;
		const name = t.title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim();
		const near = this.topics[0].file ?? this.topics.find((x) => x.file)?.file;
		try {
			const folder = this.app.fileManager.getNewFileParent(near?.path ?? "");
			const path = `${folder.isRoot() ? "" : `${folder.path}/`}${name}.md`;
			t.file = this.app.vault.getFileByPath(path) ?? (await this.app.vault.create(path, ""));
			this.draw();
			await this.openNote(t.file);
		} catch (err) {
			new Notice(`Metis: the note could not be created (${describeError(err)}).`, 8000);
		}
	}

	// ── The conversation about it ────────────────────────────────────────

	private renderTalk() {
		const { talk, side, ask } = this;
		if (!ask || this.closed) return;
		if (this.md) this.removeChild(this.md);
		this.md = this.addChild(new Component());
		const inside = talk.contains(talk.ownerDocument.activeElement);
		const writing = inside && talk.ownerDocument.activeElement instanceof HTMLTextAreaElement ? talk.ownerDocument.activeElement : null;
		const cursor = writing ? ([writing.selectionStart, writing.selectionEnd] as const) : null;
		const scroll = side.scrollTop;
		const follow = inside || side.scrollHeight - scroll - side.clientHeight < 80;
		const talking = ask.talking;
		talk.empty();
		ask.render(talk.createDiv("mt-page is-narrow is-quiz"));
		side.scrollTop = follow && talking ? side.scrollHeight : scroll;
		if (writing?.isConnected) {
			writing.focus({ preventScroll: true });
			writing.setSelectionRange(cursor![0], cursor![1]);
		}
	}

	readonly board = true;

	file(): TFile | undefined {
		const c = this.chosen;
		return (c && !isLine(c) ? c.file : undefined) ?? this.topics[0]?.file;
	}

	/** Everything on the board goes along, so that a question can be about any of it. */
	async read(): Promise<{ title: string; text: string }[]> {
		const c = (this.asked = this.chosen);
		const line = (l: Line) => `- ${l.from.title} / ${l.to.title} (${l.relation}): ${l.why}`;
		const text = [
			`In the middle: ${this.topics[0].title}`,
			`Topics:\n${this.topics.map((t, i) => `- ${t.title}${t.file || !i ? "" : " (no note yet)"}${t.what ? `: ${t.what}` : ""}`).join("\n")}`,
			`Connections:\n${this.lines.map(line).join("\n") || "none yet"}`,
		];
		const parts = [{ title: "Board of connections: a graph you made for the person, which they see in front of them", text: `${text.join("\n\n")}\n\nThe person wants to understand here, not to be quizzed: explain, and end without a question to them.` }];
		if (c) parts.push({ title: "Just chosen on the board; “this”, “here” and “this connection” mean it", text: isLine(c) ? line(c) : `${c.title}${c.what ? `: ${c.what}` : ""}` });
		return parts;
	}

	/** Something else is chosen since the last question. */
	turned(): boolean {
		return this.asked !== this.chosen;
	}

	starters(): string[] {
		const c = this.chosen;
		if (!c || this.topics.length < 2) return [];
		if (isLine(c)) return ["Explain this connection in more detail", "Give me an example of it", "How do I use them together?"];
		if (c === this.topics[0]) return ["Which connection matters most?", "Sum up the board briefly", "What should I learn next?"];
		return ["Explain this simply", "Give me an example", `What does this have to do with ${this.topics[0].title.length > 32 ? "the topic in the middle" : `“${this.topics[0].title}”`}?`];
	}

	hint(): string {
		const c = this.chosen;
		if (c && isLine(c)) return "Ask about this connection";
		return c && c !== this.topics[0] ? "Ask about this topic" : "Ask about the board";
	}

	renderPlaces(row: HTMLElement) {
		const c = this.chosen;
		row.createSpan({ cls: "mt-board-goes", text: !c || c === this.topics[0] ? "Metis sees the board" : isLine(c) ? `Board and “${c.relation}”` : `Board and “${c.title}”` });
	}

	canInsert(): boolean {
		return false;
	}
	insert() {}

	/** Who answers, without a choice: another one would mean another board. */
	renderModel(head: HTMLElement) {
		const box = head.createDiv({ cls: "mt-metis-model", attr: { "aria-label": this.plugin.local ? "Answers on this computer" : "Sends to Anthropic" } });
		setIcon(box.createSpan(), this.plugin.local ? "lock" : "cloud");
		box.createSpan({ cls: "mt-here-name", text: this.plugin.answeredBy() });
	}

	fresh() {
		this.converse();
	}
}
