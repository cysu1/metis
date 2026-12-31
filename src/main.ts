import { type App, type Editor, MarkdownView, Notice, Plugin, TFile, addIcon, normalizePath } from "obsidian";
import { BOARD_ICON, BOARD_VIEW, BoardView, type BoardAbout } from "./board";
import { ClaudeClient, describeError } from "./claude";
import { CLAUDE_MODELS, ClaudeCode, findClaude, stopClaude } from "./claude-code";
import { normalize, takeOver, urgency } from "./data";
import { LocalClient, bestModel, fits, localModels, usedModel, type LocalModel } from "./local";
import { ORB_ICON, orbIconSvg } from "./orb";
import { MetisPanel } from "./panel";
import { copiedDrawing, type CopiedDrawing } from "./picture";
import type { QuizRequest, QuizScope } from "./quiz";
import { MetisSettingTab } from "./settings";
import { Sounds } from "./sound";
import type { PluginData } from "./types";
import { Speaker } from "./voice";

/** Which model answers is remembered on this device only, under this name. */
const CHOICE = "metis-model";
/** One entry of the list of models. */
export interface Choice {
	id: string;
	label: string;
	local: boolean;
}
/** Shorter notes hold nothing to ask about. */
const MIN_BODY_CHARS = 60;
/** Questions in a quiz about a single note. */
const SINGLE_NOTE_QUESTIONS = 3;
const IMAGE_EXT = /^(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

/** An image or GIF embedded in a note, ready for an <img>. */
export interface NoteImage {
	src: string;
	label: string;
	/** The heading the image sits under, so Claude can tell step-by-step GIFs apart. */
	section: string;
	/** What to write into a note to show the same picture there. */
	embed: string;
}
export default class MetisPlugin extends Plugin {
	data!: PluginData;
	sounds = new Sounds(() => this.data.settings);
	/** The button in the corner and its panel: everything but the board happens there. */
	readonly metis = new MetisPanel(this);

	async onload() {
		this.data = normalize((await this.loadData()) as Partial<PluginData> | null);
		ClaudeClient.allowed = () => !this.local;
		ClaudeClient.person = () => this.data.settings;
		addIcon(ORB_ICON, orbIconSvg());
		this.registerView(BOARD_VIEW, (leaf) => new BoardView(leaf, this));
		this.addSettingTab(new MetisSettingTab(this.app, this));
		this.addChild(this.metis);
		this.addCommands();
		this.addMenus();
		this.registerEvent(this.app.vault.on("rename", (file, old) => this.follow(old, file.path)));
		this.app.workspace.onLayoutReady(() => {
			// Boards aren't kept, so a tab from last time would be empty.
			this.app.workspace.detachLeavesOfType(BOARD_VIEW);
			this.decorateNotes();
		});
		this.registerEvent(this.app.workspace.on("layout-change", () => this.decorateNotes()));
		// A drawing by Metis becomes a file only now that it is pasted; a mere copy leaves nothing behind.
		this.registerEvent(
			this.app.workspace.on("editor-paste", (event, editor, info) => {
				const drawing = event.defaultPrevented ? null : copiedDrawing(event.clipboardData?.getData("text/plain") ?? "");
				if (!drawing) return;
				event.preventDefault();
				void this.pasteDrawing(drawing, editor, info.file?.path ?? "");
			}),
		);
	}

	private addCommands() {
		this.addCommand({ id: "ask", name: "Ask something", callback: () => this.metis.toggle() });
		this.addCommand({ id: "quiz", name: "Quiz me on my notes", callback: () => void this.startQuiz({}) });
		const onNote = (id: string, name: string, run: (file: TFile) => void, possible = () => true) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const file = this.app.workspace.getActiveFile();
					if (file?.extension !== "md" || !possible()) return false;
					if (!checking) run(file);
					return true;
				},
			});
		onNote("ask-current", "Ask about this note", (file) => this.metis.open(file));
		onNote("quiz-current", "Quiz me on this note", (file) => void this.startQuiz({ file }));
		onNote("explain-current", "Explain this note yourself", (file) => void this.startQuiz({ file, explain: true }));
		onNote("connections-current", "Show connections of this note", (file) => void this.openBoard({ file }));
		// It searches the web, which a local model can't.
		onNote("fact-check-current", "Check the facts in this note", (file) => this.metis.factCheck(file), () => !this.local);
	}

	private addMenus() {
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || file.extension !== "md") return;
				const entry = (title: string, icon: string, run: () => void) => menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(run));
				entry("Ask Metis", ORB_ICON, () => this.metis.open(file));
				entry("Quiz me on this note", "message-circle-question", () => void this.startQuiz({ file }));
				entry("Explain it yourself", "message-circle", () => void this.startQuiz({ file, explain: true }));
				entry("Show connections", BOARD_ICON, () => void this.openBoard({ file }));
				if (!this.local) entry("Check facts", "shield-check", () => this.metis.factCheck(file));
			}),
		);
	}

	onunload() {
		stopClaude();
		this.sounds.close();
		for (const el of this.headerButtons) el.remove();
	}

	async save() {
		await this.saveData(this.data);
	}

	/** data.json changed on another device through a sync service. */
	async onExternalSettingsChange() {
		const theirs = normalize((await this.loadData()) as Partial<PluginData> | null);
		// Only write back what the other device didn't have yet; otherwise the two would ping-pong.
		if (takeOver(this.data, theirs)) await this.save();
	}

	/** What is known about a note goes along when it is moved. */
	private follow(from: string, to: string) {
		const { quizzes } = this.data;
		if (!quizzes[from]) return;
		quizzes[to] = quizzes[from];
		delete quizzes[from];
		void this.save();
	}

	private decorated = new WeakSet<MarkdownView>();
	private headerButtons: HTMLElement[] = [];

	/** Adds the Metis button to every open note's header, once per note view. */
	private decorateNotes() {
		for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(view instanceof MarkdownView) || this.decorated.has(view)) continue;
			this.decorated.add(view);
			this.headerButtons.push(view.addAction(ORB_ICON, "Ask Metis", () => view.file && this.metis.open(view.file)));
		}
	}

	/** Saves the drawing where the vault keeps its attachments and shows it at the cursor. */
	private async pasteDrawing(drawing: CopiedDrawing, editor: Editor, notePath: string) {
		const { vault, fileManager } = this.app;
		try {
			// Pasted a second time, the same file is used again.
			let file = drawing.path ? vault.getFileByPath(drawing.path) : null;
			if (!file) {
				file = await vault.create(await fileManager.getAvailablePathForAttachment(`${drawing.name}.svg`, notePath), drawing.svg);
				drawing.path = file.path;
			}
			const link = fileManager.generateMarkdownLink(file, notePath);
			editor.replaceSelection(link.startsWith("!") ? link : `!${link}`);
		} catch (err) {
			new Notice(`Metis: the picture could not be inserted (${describeError(err)}).`, 8000);
		}
	}

	/** Opens a board of what a note or an answer is connected with. It is gone once its tab is closed. */
	async openBoard(about: BoardAbout) {
		if (!this.metisReady()) return void this.ai();
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: BOARD_VIEW, active: true });
		await this.app.workspace.revealLeaf(leaf);
		if (leaf.view instanceof BoardView) leaf.view.begin(about);
	}

	/** Whether Metis can answer on this device. */
	metisReady(): boolean {
		return this.local || !!findClaude(this.data.settings.claudePath);
	}

	openSettings() {
		// Not part of the public API, but stable since the first versions.
		const { setting } = this.app as App & { setting?: { open(): void; openTabById(id: string): void } };
		setting?.open();
		setting?.openTabById(this.manifest.id);
	}

	// ── Quizzes ──────────────────────────────────────────────────────────

	speaker(): Speaker {
		return new Speaker(() => this.data.settings);
	}

	/** Starts a quiz in the panel. */
	async startQuiz(request: QuizRequest) {
		const scope = await this.quizScope(request);
		if (scope) this.metis.startQuiz(scope);
	}

	/** Picks the notes: the one that was meant, or several, with what was shaky or long ago first. */
	private async quizScope(request: QuizRequest): Promise<QuizScope | null> {
		const { file } = request;
		if (file) {
			if ((await this.noteBody(file)).length < MIN_BODY_CHARS) {
				new Notice(`“${file.basename}” is too short for a quiz.`);
				return null;
			}
			return { request, files: [file], questions: request.explain ? 1 : SINGLE_NOTE_QUESTIONS };
		}
		const files: TFile[] = [];
		const candidates = this.eligibleFiles()
			.map((f) => ({ f, score: Math.random() * 0.8 + urgency(this.data.quizzes[f.path]) }))
			.sort((a, b) => b.score - a.score);
		for (const { f } of candidates) {
			if (files.length >= this.data.settings.quizNotes) break;
			if ((await this.noteBody(f)).length >= MIN_BODY_CHARS) files.push(f);
		}
		if (files.length) return { request, files, questions: files.length };
		new Notice("Metis found no notes to ask about. Check the folders in the settings.");
		return null;
	}

	/** Remembers how it went, for the choice of notes in the next quiz. */
	async recordQuiz(results: { path: string; right: boolean }[]) {
		const at = Date.now();
		const shaky = new Set(results.filter((r) => !r.right).map((r) => r.path));
		for (const { path } of results) this.data.quizzes[path] = { at, shaky: shaky.has(path) };
		await this.save();
	}

	// ── Notes ────────────────────────────────────────────────────────────

	private folderList(value: string): string[] {
		return value
			.split(",")
			.map((s) => normalizePath(s.trim()))
			.filter((s) => s && s !== "/");
	}

	isEligible(file: TFile): boolean {
		if (file.extension !== "md" || file.path.endsWith(".excalidraw.md")) return false;
		const inside = (folder: string) => file.path === folder || file.path.startsWith(folder + "/");
		const include = this.folderList(this.data.settings.includeFolders);
		if (include.length && !include.some(inside)) return false;
		if (this.folderList(this.data.settings.excludeFolders).some(inside)) return false;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		return fm?.metis !== false;
	}

	eligibleFiles(): TFile[] {
		return this.app.vault.getMarkdownFiles().filter((f) => this.isEligible(f));
	}

	async noteBody(file: TFile): Promise<string> {
		const raw = await this.app.vault.cachedRead(file);
		return raw
			.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "")
			.replace(/!\[\[[^\]]*\]\]/g, "")
			.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
			.replace(/<!--[\s\S]*?-->/g, "")
			.trim();
	}

	/** The note's images and GIFs in order: vault files (![[x.gif]]) and linked ones (![alt](https://…)). */
	async noteImages(file: TFile): Promise<NoteImage[]> {
		const raw = await this.app.vault.cachedRead(file);
		const images: NoteImage[] = [];
		for (const m of raw.matchAll(/!\[\[([^\]|#]+)[^\]]*\]\]|!\[([^\]]*)\]\(\s*<?(https?:[^)\s>]+)/g)) {
			const headings = raw.slice(0, m.index).match(/^#{1,6}\s+.+$/gm);
			const section = headings ? headings[headings.length - 1].replace(/^#+\s+/, "").trim() : "";
			let image: NoteImage | null = null;
			if (m[1]) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(m[1].trim(), file.path);
				if (dest && IMAGE_EXT.test(dest.extension)) image = { src: this.app.vault.getResourcePath(dest), label: dest.basename, section, embed: `![[${dest.path}]]` };
			} else {
				const alt = m[2].split("|")[0].trim();
				image = { src: m[3], label: alt && alt !== "null" ? alt : "Picture", section, embed: `![${alt && alt !== "null" ? alt : ""}](${m[3]})` };
			}
			// The same GIF embedded twice counts once.
			if (image && !images.some((i) => i.src === image.src)) images.push(image);
		}
		return images;
	}

	// ── Who answers ──────────────────────────────────────────────────────

	/** Kept on this device and not in data.json: choosing Claude here must not switch another synced computer over. */
	get local(): boolean {
		return this.app.loadLocalStorage(CHOICE) !== "claude";
	}

	/** Every open conversation ends, so that nothing said to the one goes along to the other. */
	private setLocal(local: boolean) {
		this.app.saveLocalStorage(CHOICE, local ? "local" : "claude");
		this.metis.forget();
		// What one of them found must not go along to the other either.
		this.app.workspace.detachLeavesOfType(BOARD_VIEW);
	}

	/** Everything that can answer on this device, the models on this computer and Claude, in one list. */
	async models(): Promise<{ all: Choice[]; found: LocalModel[]; problem?: string }> {
		const claude: Choice[] = CLAUDE_MODELS.map((x) => ({ id: `claude:${x.id}`, label: x.name, local: false }));
		let found: LocalModel[] = [];
		let problem: string | undefined;
		try {
			found = await localModels();
		} catch (err) {
			problem = describeError(err);
		}
		const good = found.filter((x) => !x.slow && fits(x));
		const best = bestModel(found);
		const own: Choice[] = (good.length ? good : found).map((x) => ({ id: `local:${x.name}`, label: `${x.name}, ${(x.size / 1e9).toFixed(1)} GB`, local: true }));
		return { all: [{ id: "local:", label: best ? `Automatic (${best.name})` : "Automatic", local: true }, ...own, ...claude], found, problem };
	}

	/** The id of what answers now; without a model that still works here, the automatic choice. */
	chosen(all: Choice[]): string {
		const { localModel, model } = this.data.settings;
		const id = this.local ? `local:${localModel}` : `claude:${model}`;
		return all.some((c) => c.id === id) ? id : this.local ? "local:" : `claude:${CLAUDE_MODELS[0].id}`;
	}

	async choose(id: string) {
		const local = id.startsWith("local:");
		const name = id.slice(id.indexOf(":") + 1);
		if (local) this.data.settings.localModel = name;
		else this.data.settings.model = name;
		this.data.settingsAt = Date.now();
		this.setLocal(local);
		await this.save();
	}

	/** Who answers, in one or two words. */
	answeredBy(): string {
		const { localModel, model } = this.data.settings;
		if (!this.local) return model ? (CLAUDE_MODELS.find((x) => x.id === model)?.name ?? "Claude") : "Claude";
		return (usedModel(localModel) ?? localModel).replace(/:latest$/, "") || "Local";
	}


	/** Whoever the settings say. There is no fallback: a question meant for this computer never goes to Claude. */
	ai(): ClaudeClient | null {
		if (this.local) return new LocalClient(this.data.settings.localModel);
		const { claudePath, model } = this.data.settings;
		const bin = findClaude(claudePath);
		if (bin) return new ClaudeClient(new ClaudeCode(bin, CLAUDE_MODELS.some((x) => x.id === model) ? model : ""));
		new Notice("Metis: Claude Code was not found. Install it, enter its path in the settings, or choose a model on this computer.", 8000);
		this.openSettings();
		return null;
	}
}
