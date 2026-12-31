/**
 * Metis everywhere: a button with the form in the corner, and the conversation in a panel over whatever is
 * open. The panel says what Metis gets to see, and every part of that can be switched off before asking.
 */
import { Component, ItemView, MarkdownRenderer, MarkdownView, Menu, Notice, Scope, TFile, setIcon, type View } from "obsidian";
import { Ask, type Action, type Surroundings } from "./ask";
import { LocalClient } from "./local";
import type MetisPlugin from "./main";
import { Height, SETTLE } from "./motion";
import { FormIcon } from "./orb";
import { Quiz, type QuizScope, type TalkHost } from "./quiz";
import { TOUCH } from "./platform";

/** Of a view that is no note, this much of its visible text goes along. */
const VIEW_CHARS = 6000;
/** Views with nothing in them to talk about. */
const NO_VIEW = new Set(["empty", "metis-connections"]);

interface Place {
	/** Remembers across redraws what was switched on or off. */
	key: string;
	label: string;
	icon: string;
	/** Goes along without being asked for. */
	on: boolean;
	file?: TFile;
	text?: () => string;
}

export class MetisPanel extends Component implements Surroundings {
	private button: HTMLButtonElement | null = null;
	private form: FormIcon | null = null;
	private opened = false;
	/** Opening or closing, as one movement that can turn round half way. */
	private moving: Animation[] | null = null;
	private height: Height | null = null;
	private panel: HTMLElement | null = null;
	private ask: Ask | null = null;
	/** A quiz takes the place of the conversation, which waits behind it. */
	private quiz: Quiz | null = null;
	private md: Component | null = null;
	private scope: Scope;
	private scoped = false;
	/** A note Metis was opened on from its menu, though another one is on screen. */
	private pinned: TFile | null = null;
	private chosen = new Map<string, boolean>();
	private wasBusy = false;

	constructor(private plugin: MetisPlugin) {
		super();
		this.scope = new Scope(plugin.app.scope);
		this.scope.register([], "Escape", () => {
			this.close();
			return false;
		});
	}

	onload() {
		const { workspace } = this.plugin.app;
		workspace.onLayoutReady(() => this.attach());
		this.registerEvent(workspace.on("layout-change", () => this.attach()));
		const moved = () => {
			this.attach();
			if (this.isOpen && !this.quiz) this.ask?.moved();
		};
		this.registerEvent(workspace.on("active-leaf-change", moved));
		this.registerEvent(workspace.on("file-open", moved));
	}

	onunload() {
		this.end();
		this.unscope();
		this.form?.close();
		this.panel?.remove();
		this.button?.remove();
		this.panel = this.button = null;
	}

	private get isOpen(): boolean {
		return this.opened;
	}

	/** Puts button and panel into the main area. Obsidian builds that anew when a workspace is loaded. */
	attach() {
		const root = this.plugin.app.workspace.containerEl.ownerDocument.querySelector<HTMLElement>(".workspace-split.mod-root");
		if (!root) return;
		if (!this.panel) {
			this.panel = createDiv({ cls: "mt-view mt-metis", attr: { role: "dialog", "aria-labelledby": "mt-metis-name", tabindex: "-1" } });
			this.height = new Height(this.panel);
			this.registerDomEvent(this.panel, "keydown", (e) => this.onKey(e));
			// While someone writes here, the keys belong to the panel and not to the view behind it.
			this.registerDomEvent(this.panel, "focusin", () => {
				if (!this.scoped) this.plugin.app.keymap.pushScope(this.scope);
				this.scoped = true;
			});
			this.registerDomEvent(this.panel, "focusout", (e) => {
				if (!this.panel?.contains(e.relatedTarget as Node | null)) this.unscope();
			});
		}
		if (!this.button) {
			this.button = createEl("button", { cls: "mt-metis-button", attr: { type: "button", "aria-label": "Ask Metis" } });
			const form = (this.form = new FormIcon(this.button));
			// A finger has no "over": there the form would stay open after the tap.
			this.registerDomEvent(this.button, "pointerenter", (e) => e.pointerType === "mouse" && form.to(1));
			this.registerDomEvent(this.button, "pointerleave", () => form.to(0));
			this.button.onclick = () => this.open();
		}
		if (this.button.parentElement !== root) root.append(this.button, this.panel);
		this.button.toggleClass("is-off", !this.plugin.data.settings.metisButton);
		// How far Obsidian's floating bar reaches up on the phone; only views know that.
		const view = this.view();
		const bar = TOUCH && view instanceof ItemView ? getComputedStyle(view.contentEl).getPropertyValue("--view-bottom-spacing").trim() : "";
		root.style.setProperty("--mt-bar", bar || (TOUCH && root.ownerDocument.querySelector(".mobile-navbar") ? "72px" : "0px"));
	}

	// ── Opening and closing ──────────────────────────────────────────────

	/** The one that is on screen. */
	private get talk(): Ask | Quiz | null {
		return this.quiz ?? this.ask;
	}

	/** Opens the panel where one is; `file` when it is about a certain note. */
	open(file?: TFile) {
		this.attach();
		if (!this.panel) return;
		if (file) {
			this.pinned = file === this.plugin.app.workspace.getActiveFile() ? null : file;
			// Choosing the note's own menu says that it is meant.
			this.chosen.set(file.path, true);
		}
		// Who asks about a note has finished with the quiz.
		if (file) this.endQuiz();
		if (!this.talk && !this.begin()) return;
		this.show();
	}

	private show() {
		if (!this.panel) return;
		const was = this.opened;
		this.opened = true;
		this.button?.removeClass("is-ready", "is-busy");
		this.button?.addClass("is-hidden");
		this.form?.to(0);
		this.panel.addClass("is-open");
		this.talk?.back();
		this.render();
		if (!was) this.move(true);
		// On the phone the keyboard would cover the greeting before it was read.
		if (!TOUCH) this.panel.querySelector("textarea")?.focus({ preventScroll: true });
	}

	toggle() {
		if (this.isOpen) this.close();
		else this.open();
	}

	/** The conversation stays, and an answer on its way still arrives. */
	close() {
		if (!this.isOpen) return;
		const active = this.panel?.ownerDocument.activeElement as HTMLElement | null | undefined;
		const inside = !!active && !!this.panel?.contains(active);
		this.opened = false;
		this.move(false);
		this.button?.removeClass("is-hidden");
		this.unscope();
		this.talk?.away();
		this.wasBusy = !!this.talk?.working;
		this.button?.toggleClass("is-busy", this.wasBusy);
		if (!inside) return;
		const view = this.view();
		if (view instanceof MarkdownView && !TOUCH) view.editor.focus();
		else active?.blur();
	}

	/**
	 * The panel comes out of the button and goes back into it; on the phone it comes up from below.
	 * Called back half way, the same movement runs the other way round instead of jumping.
	 */
	private move(open: boolean) {
		const { panel } = this;
		if (!panel) return;
		const done = () => {
			this.moving = null;
			if (!this.opened) panel.removeClass("is-open");
		};
		if (this.moving) {
			for (const m of this.moving) m.updatePlaybackRate(-m.playbackRate);
			return;
		}
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
		this.height?.stop();
		const { offsetWidth: w, offsetHeight: h } = panel;
		// It starts as the button: same place, size and surface.
		const shut = TOUCH
			? { transform: "translateY(100%)" }
			: { clipPath: `inset(${Math.max(0, h - 44)}px 0px 0px ${Math.max(0, w - 44)}px round 5px)`, backgroundColor: this.button ? getComputedStyle(this.button).backgroundColor : "transparent" };
		// Beyond the edge, so the shadow shows too.
		const wide = TOUCH ? { transform: "none" } : { clipPath: "inset(-56px -56px -56px -56px round 8px)", backgroundColor: getComputedStyle(panel).backgroundColor };
		const [gone, there] = [{ opacity: 0 }, { opacity: 1 }];
		const timing = { duration: open ? 420 : 300, easing: SETTLE, fill: "both" as const };
		const moving = [panel.animate(open ? [shut, wide] : [wide, shut], timing)];
		// What stands in it comes a little later than the surface, and leaves a little earlier.
		const page = panel.firstElementChild;
		if (page && !TOUCH) moving.push(page.animate(open ? [gone, { ...gone, offset: 0.15 }, there] : [there, { ...gone, offset: 0.6 }, gone], timing));
		moving[0].onfinish = () => {
			done();
			for (const m of moving) m.cancel();
		};
		this.moving = moving;
	}

	private unscope() {
		if (this.scoped) this.plugin.app.keymap.popScope(this.scope);
		this.scoped = false;
	}

	private begin(): boolean {
		const client = this.plugin.ai();
		if (!client) return false;
		const ask: Ask = new Ask(this.plugin, client, { here: this }, this.host(() => this.talk === ask));
		this.ask = ask;
		return true;
	}

	/** What a conversation or a quiz needs from the panel; `current` says whether it is the one on screen. */
	private host(current: () => boolean): TalkHost {
		return {
			render: () => current() && this.render(),
			markdown: (parent, text, sourcePath = "") => {
				const el = parent.createDiv("markdown-rendered");
				void MarkdownRenderer.render(this.plugin.app, text, el, sourcePath, this.md!);
				return el;
			},
			openNote: (path) => {
				const file = this.plugin.app.vault.getFileByPath(path);
				if (file) void this.plugin.app.workspace.getLeaf("tab").openFile(file);
				else new Notice("This note no longer exists.");
				if (TOUCH) this.close();
			},
			exit: () => this.leaveQuiz(),
			close: () => this.close(),
			restart: (request) => void this.plugin.startQuiz(request),
			focus: () => this.panel?.focus({ preventScroll: true }),
		};
	}

	/** Quizzes the person right here. */
	startQuiz(scope: QuizScope) {
		const client = this.plugin.ai();
		if (!client) return;
		this.attach();
		this.endQuiz();
		const quiz: Quiz = new Quiz(this.plugin, client, scope, this.host(() => this.talk === quiz));
		this.quiz = quiz;
		this.show();
		void quiz.run();
	}

	/** Back to the conversation as it was. */
	private leaveQuiz() {
		this.endQuiz();
		if (this.ask || this.begin()) this.show();
		else this.close();
	}

	/** Checks a note's claims against the web; the result can be asked about right there. */
	factCheck(file: TFile) {
		if (this.plugin.local) return void new Notice("The fact check searches the web, so it only works with Claude.");
		this.open(file);
		void this.ask?.factCheck(file);
	}

	private endQuiz() {
		this.quiz?.dispose();
		this.quiz = null;
	}

	private end() {
		this.endQuiz();
		this.ask?.dispose();
		this.ask = null;
		if (this.md) this.removeChild(this.md);
		this.md = null;
	}

	/** Somebody else answers from now on: what was said so far must not go along to them. */
	forget() {
		this.close();
		this.end();
		this.button?.removeClass("is-busy", "is-ready");
		this.wasBusy = false;
	}

	/** Forgets the conversation and starts the next one. */
	fresh() {
		this.end();
		this.pinned = null;
		this.chosen.clear();
		if (this.begin()) {
			this.render();
			if (!TOUCH) this.panel?.querySelector("textarea")?.focus({ preventScroll: true });
		} else this.close();
	}

	private onKey(e: KeyboardEvent) {
		if (e.key === "Escape" && !e.isComposing) {
			e.preventDefault();
			e.stopPropagation();
			this.close();
			return;
		}
		this.talk?.onKey(e);
		// Single letters are shortcuts in some views behind the panel.
		if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
	}

	private render() {
		const { panel, talk } = this;
		if (!panel || !talk) return;
		if (!this.isOpen) {
			// The button shows that Metis is thinking, and then that an answer waits.
			this.button?.toggleClass("is-busy", talk.working);
			if (this.wasBusy && !talk.working) this.button?.addClass("is-ready");
			this.wasBusy = talk.working;
			return;
		}
		if (this.md) this.removeChild(this.md);
		this.md = this.addChild(new Component());
		const scroll = panel.scrollTop;
		const focused = panel.contains(panel.ownerDocument.activeElement);
		const writing = focused && panel.ownerDocument.activeElement?.instanceOf(HTMLTextAreaElement) ? panel.ownerDocument.activeElement : null;
		const cursor = writing ? ([writing.selectionStart, writing.selectionEnd] as const) : null;
		// The panel grows with the conversation; only at its full height does it begin to scroll.
		const before = this.height?.now ?? 0;
		const follow = panel.scrollHeight - scroll - panel.clientHeight < 80;
		panel.empty();
		const page = panel.createDiv("mt-page is-narrow is-quiz");
		talk.render(page);
		// While it opens, the panel already has its full height.
		if (!this.moving && page.isConnected && before) this.height?.from(before);
		panel.scrollTop = follow ? panel.scrollHeight : scroll;
		// Whoever may be in danger sees the numbers first, however long the answer gets.
		const help = panel.querySelector<HTMLElement>(".mt-talk-me.is-current + .mt-help");
		if (help && follow) panel.scrollTop = Math.max(0, panel.scrollTop + help.getBoundingClientRect().top - panel.getBoundingClientRect().top - 64);
		// Redrawing takes the cursor out of the line; it goes back where it was.
		if (writing?.isConnected) {
			writing.focus({ preventScroll: true });
			writing.setSelectionRange(cursor![0], cursor![1]);
		} else if (focused) panel.focus({ preventScroll: true });
	}

	// ── What Metis gets to see ───────────────────────────────────────────

	private view(): View | null {
		return this.plugin.app.workspace.getMostRecentLeaf()?.view ?? null;
	}

	private places(): Place[] {
		const view = this.view();
		const places: Place[] = [];
		const note = (file: TFile) => places.push({ key: file.path, label: file.basename, icon: "file-text", on: this.plugin.isEligible(file), file });
		if (this.pinned) note(this.pinned);
		else if (view instanceof MarkdownView) {
			if (view.file) note(view.file);
		} else if (view instanceof ItemView && !NO_VIEW.has(view.getViewType())) {
			const type = view.getViewType();
			// Another plugin's view may hold anything, so it goes along only after a click.
			places.push({ key: `view:${type}`, label: view.getDisplayText() || "This view", icon: view.getIcon() || "app-window", on: false, text: () => view.contentEl.innerText });
		}
		return places;
	}

	private isOn(place: Place): boolean {
		return this.chosen.get(place.key) ?? place.on;
	}

	file(): TFile | undefined {
		return this.places().find((p) => p.file && this.isOn(p))?.file;
	}

	hidden(): TFile | undefined {
		return this.places().find((p) => p.file && !this.isOn(p))?.file;
	}

	async read(): Promise<{ title: string; text: string }[]> {
		const parts: { title: string; text: string }[] = [];
		for (const place of this.places()) {
			if (!this.isOn(place)) continue;
			if (place.text) {
				const text = place.text().replace(/\n{3,}/g, "\n\n").trim().slice(0, VIEW_CHARS);
				if (text) parts.push({ title: `View “${place.label}”`, text });
			} else {
				const view = this.view();
				const marked = view instanceof MarkdownView && view.file === place.file ? view.editor.getSelection().trim() : "";
				if (marked) parts.push({ title: "Marked passage in this note", text: marked.slice(0, VIEW_CHARS) });
			}
		}
		return parts;
	}

	starters(): string[] {
		const on = this.places().filter((p) => this.isOn(p));
		if (on.some((p) => p.file)) return ["What is unclear here?", "Sum this up briefly"];
		return on.length ? ["What am I looking at?", "What do I do next?"] : [];
	}

	actions(): Action[] {
		const file = this.file();
		const quiz: Action = { label: file ? "Quiz me" : "Quiz me on my notes", icon: "message-circle-question", run: () => void this.plugin.startQuiz({ file }) };
		return file ? [quiz, { label: "Let me explain it", icon: "message-circle", run: () => void this.plugin.startQuiz({ file, explain: true }) }] : [quiz];
	}

	hint(): string {
		const on = this.places().filter((p) => this.isOn(p));
		if (on.some((p) => p.file)) return "Ask about this note";
		return on.length ? `Ask about ${on[0].label}` : "Ask Metis anything";
	}

	renderPlaces(row: HTMLElement) {
		for (const place of this.places()) {
			const on = this.isOn(place);
			const b = row.createEl("button", { cls: on ? "is-on" : "", attr: { type: "button", "aria-pressed": String(on), "aria-label": on ? `Metis sees “${place.label}”. Click to leave it out.` : `Metis doesn't see “${place.label}”. Click to include it.` } });
			setIcon(b.createSpan("mt-here-icon"), on ? place.icon : "plus");
			b.createSpan({ cls: "mt-here-name", text: place.label });
			b.onclick = () => {
				this.chosen.set(place.key, !on);
				this.ask?.moved();
			};
		}
	}

	renderModel(head: HTMLElement) {
		const { plugin } = this;
		const b = head.createEl("button", { cls: "mt-metis-model", attr: { type: "button", "aria-label": plugin.local ? "Answers on this computer. Change model" : "Sends to Anthropic. Change model" } });
		setIcon(b.createSpan(), plugin.local ? "lock" : "cloud");
		const name = b.createSpan({ cls: "mt-here-name", text: plugin.answeredBy() });
		// "Automatic" says nothing: once the model is found, its name stands here.
		if (plugin.local && plugin.answeredBy() === "Local")
			void new LocalClient(plugin.data.settings.localModel).pick().then(
				() => (name.textContent = plugin.answeredBy()),
				() => undefined,
			);
		b.onclick = async () => {
			const box = b.getBoundingClientRect();
			const talking = !!this.panel?.querySelector(".mt-talk-me");
			const { all } = await plugin.models();
			const now = plugin.chosen(all);
			const menu = new Menu();
			for (const local of [true, false]) {
				menu.addItem((i) => i.setTitle(local ? "On this computer" : "Claude, sends to Anthropic").setIsLabel(true));
				for (const c of all.filter((x) => x.local === local))
					menu.addItem((i) =>
						i
							.setTitle(c.label)
							.setChecked(c.id === now)
							.onClick(async () => {
								if (c.id === now) return;
								const { pinned } = this;
								await plugin.choose(c.id);
								this.open(pinned ?? undefined);
							}),
					);
				menu.addSeparator();
			}
			if (talking) menu.addItem((i) => i.setTitle("Changing it starts a new conversation").setIsLabel(true));
			menu.showAtPosition({ x: box.left, y: box.bottom + 4 });
		};
	}

	canInsert(): boolean {
		const view = this.view();
		return view instanceof MarkdownView && view.getMode() === "source";
	}

	/** Writes an answer into the open note, below the cursor's line. One undo takes it back. */
	insert(text: string) {
		const view = this.view();
		if (!(view instanceof MarkdownView) || view.getMode() !== "source") return void new Notice("Open a note for editing first.");
		const { editor } = view;
		const { line } = editor.getCursor("to");
		const here = editor.getLine(line);
		const at = { line, ch: here.length };
		const added = `${here.trim() ? "\n\n" : ""}${text}\n`;
		editor.replaceRange(added, at);
		new Notice(`Inserted into “${view.file?.basename ?? "the note"}”.`);
	}
}
