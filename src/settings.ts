import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import { describeError } from "./claude";
import { ClaudeCode, findClaude } from "./claude-code";
import { LocalClient, download, fits, hasOllama, memoryGb, suggestion, type LocalModel } from "./local";
import type MetisPlugin from "./main";
import { LONGEST } from "./person";
import { TONES, type ToneChoice } from "./sound";
import type { Settings } from "./types";
import { Speaker, listVoices } from "./voice";

type Update = (patch: Partial<Settings>) => Promise<void>;

export class MetisSettingTab extends PluginSettingTab {
	private preview: Speaker | null = null;

	constructor(
		app: App,
		private plugin: MetisPlugin,
	) {
		super(app, plugin);
	}

	hide() {
		this.preview?.stop();
		this.preview = null;
	}

	display() {
		const { containerEl, plugin } = this;
		const s = plugin.data.settings;
		const update: Update = async (patch) => {
			Object.assign(s, patch);
			plugin.data.settingsAt = Date.now();
			await plugin.save();
		};
		containerEl.empty();
		this.model(containerEl, s, update);
		if (!plugin.local) this.claude(containerEl, s, update);
		this.you(containerEl, s, update);
		this.notes(containerEl, s, update);
		this.quizzes(containerEl, s, update);
		this.sounds(containerEl, s, update);
	}

	/** One list for everything that can answer: the models on this computer and Claude. */
	private model(el: HTMLElement, s: Settings, update: Update) {
		const { plugin } = this;
		const row = new Setting(el).setName("Model").setDesc("Looking for models …");
		const offer = () => {
			const best = suggestion();
			row.addButton((b) =>
				b.setButtonText(`Download ${best.name}`).onClick(() => {
					void (async () => {
						b.setDisabled(true);
						try {
							await download(best.name, (share) => {
							b.setButtonText(`${Math.round(share * 100)}%`);
						});
							await update({ localModel: best.name });
							new Notice("The model is ready.");
							this.display();
						} catch (err) {
							new Notice(`Metis: ${describeError(err)}`, 8000);
							b.setButtonText(`Download ${best.name}`).setDisabled(false);
						}
					})();
				}),
			);
			return `There is no model on this computer yet. ${best.name} suits ${memoryGb()} GB of memory, the download is about ${best.gb} GB.`;
		};
		const about = (found: LocalModel[], problem?: string): string => {
			if (!plugin.local) return "Claude answers. Your questions and the notes that fit them go to Anthropic. The choice counts for this device only.";
			if (problem) {
				row.addButton((b) => b.setButtonText(hasOllama() ? "Try again" : "Get Ollama").onClick(() => (hasOllama() ? this.display() : window.open("https://ollama.com/download"))));
				return problem;
			}
			if (!found.length) return offer();
			const slow = found.filter((x) => x.slow).map((x) => x.name);
			const big = found.filter((x) => !x.slow && !fits(x)).map((x) => x.name);
			return [
				"Runs on this computer, nothing leaves it. Larger models answer better, smaller ones faster.",
				slow.length ? `Left out: ${slow.join(", ")}, because it thinks for minutes before every answer.` : "",
				big.length ? `Too large for ${memoryGb()} GB of memory: ${big.join(", ")}.` : "",
			]
				.filter(Boolean)
				.join(" ");
		};
		void plugin.models().then(({ all, found, problem }) => {
			if (!row.settingEl.isConnected) return;
			row.setDesc(about(found, problem));
			row.addDropdown((d) => {
				for (const local of [true, false]) {
					const group = d.selectEl.createEl("optgroup", { attr: { label: local ? "On this computer" : "Claude (sends to Anthropic)" } });
					for (const c of all.filter((x) => x.local === local)) group.createEl("option", { text: c.label, value: c.id });
				}
				d.setValue(plugin.chosen(all)).onChange(async (id) => {
					await plugin.choose(id);
					this.display();
				});
			});
			if (!plugin.local || !found.length) return;
			row.addButton((b) =>
				b.setButtonText("Test").onClick(async () => {
					b.setButtonText("Loading …").setDisabled(true);
					const begun = performance.now();
					try {
						const client = new LocalClient(s.localModel);
						await client.test();
						new Notice(`${await client.pick()} answers. It took ${((performance.now() - begun) / 1000).toFixed(1)} seconds; the first time, the model has to load.`, 8000);
					} catch (err) {
						new Notice(`Metis: ${describeError(err)}`, 8000);
					}
					b.setButtonText("Test").setDisabled(false);
				}),
			);
		});
	}

	private claude(el: HTMLElement, s: Settings, update: Update) {
		const found = findClaude(s.claudePath);
		const about = createFragment((f) => {
			if (found) return f.appendText(`Metis uses the Claude Code on this computer and the account you are signed in with there. Found: ${found}`);
			f.appendText("Claude Code was not found. ");
			f.createEl("a", { text: "Install it", href: "https://code.claude.com/docs/en/setup" });
			f.appendText(", open the terminal, run “claude” and sign in with your Claude account. Then come back here.");
		});
		const row = new Setting(el).setName("Claude Code").setDesc(about);
		if (found)
			row.addButton((b) =>
				b.setButtonText("Test connection").onClick(async () => {
					b.setDisabled(true);
					try {
						new Notice(`Claude Code is signed in: ${await new ClaudeCode(found, "").status()}`);
					} catch (err) {
						new Notice(`Metis: ${describeError(err)}`, 8000);
					}
					b.setDisabled(false);
				}),
			);
		else row.addButton((b) => b.setButtonText("Look again").onClick(() => this.display()));
		new Setting(el)
			.setName("Path to Claude Code")
			.setDesc("Only needed when Metis doesn't find it by itself.")
			.addText((t) => t.setPlaceholder("~/.local/bin/claude").setValue(s.claudePath).onChange((v) => update({ claudePath: v.trim() })));
	}

	private you(el: HTMLElement, s: Settings, update: Update) {
		new Setting(el)
			.setName("Your name")
			.setDesc("What Metis calls you. Can stay empty.")
			.addText((t) => t.setValue(s.name).onChange((v) => update({ name: v.trim() })));
		const row = new Setting(el).setName("Instructions to Metis").setClass("mt-setting-wide");
		const say = (length: number) =>
			row.setDesc(length > LONGEST ? `${length} characters. Metis reads only the first ${LONGEST} and follows short instructions better.` : "What you want to learn, how Metis should explain, what it should leave out. It reads this before every answer.");
		say(s.instructions.length);
		row.addTextArea((t) => {
			t.inputEl.rows = 8;
			t.setPlaceholder("I am a designer and want to give reasons for my decisions.\nExplain with examples from design.\nWhen my answer is wrong, give me a hint before the solution.")
				.setValue(s.instructions)
				.onChange((v) => {
					say(v.length);
					void update({ instructions: v });
				});
		});
		new Setting(el)
			.setName("Button in the corner")
			.setDesc("Without it, open Metis with the command “Ask something”.")
			.addToggle((t) =>
				t.setValue(s.metisButton).onChange(async (v) => {
					await update({ metisButton: v });
					this.plugin.metis.attach();
				}),
			);
		new Setting(el)
			.setName("Animation")
			.setDesc("The form that moves while Metis thinks. Counts from the next conversation on.")
			.addToggle((t) => t.setValue(s.animation).onChange((v) => update({ animation: v })));
	}

	private notes(el: HTMLElement, s: Settings, update: Update) {
		new Setting(el).setName("Notes").setHeading();
		new Setting(el)
			.setName("Folders")
			.setDesc("Metis only uses notes in these folders, separated by commas. Empty means the whole vault.")
			.addText((t) => t.setPlaceholder("Notes, Books").setValue(s.includeFolders).onChange((v) => update({ includeFolders: v })));
		new Setting(el)
			.setName("Excluded folders")
			.setDesc("Separated by commas. To leave out a single note, add “metis: false” to its properties.")
			.addTextArea((t) => t.setPlaceholder("Journal, Templates").setValue(s.excludeFolders).onChange((v) => update({ excludeFolders: v })));
	}

	private quizzes(el: HTMLElement, s: Settings, update: Update) {
		new Setting(el).setName("Quizzes").setHeading();
		this.slider(el, "Ideas per quiz", "Each comes from one note. What was shaky the last time comes first.", [3, 10, 1], s.quizNotes, (v) => update({ quizNotes: v }));
		this.slider(el, "Depth", "How many steps Metis takes per idea at most: 0 means three, 1 four, 2 five. Asking for a hint, an explanation or an example doesn't count.", [0, 2, 1], s.followUps, (v) => update({ followUps: v }));
		new Setting(el)
			.setName("Read aloud")
			.setDesc("A voice of your system reads questions and feedback. Nothing is sent anywhere for this.")
			.addToggle((t) =>
				t.setValue(s.readAloud).onChange(async (v) => {
					await update({ readAloud: v });
					this.display();
				}),
			);
		if (!s.readAloud) return;
		new Setting(el)
			.setName("Voice")
			.addDropdown((d) => {
				d.addOption("", "System default");
				for (const v of listVoices()) d.addOption(v.name, `${v.name} (${v.lang})`);
				d.setValue(s.voice).onChange((v) => update({ voice: v }));
			})
			.addExtraButton((b) =>
				b
					.setIcon("volume-2")
					.setTooltip("Listen")
					.onClick(() => {
						this.preview ??= new Speaker(() => s);
						void this.preview.speak("Tell me in your own words what you wrote down about this.");
					}),
			);
		this.slider(el, "Speed", "1 is normal.", [0.6, 1.6, 0.1], s.voiceRate, (v) => update({ voiceRate: v }));
	}

	private sounds(el: HTMLElement, s: Settings, update: Update) {
		const { sounds } = this.plugin;
		new Setting(el).setName("Sounds").setHeading();
		new Setting(el)
			.setName("Sound for right answers")
			.setDesc("And a short melody at the end of a quiz.")
			.addToggle((t) => t.setValue(s.sound).onChange((v) => update({ sound: v })));
		new Setting(el)
			.setName("Tone")
			.addDropdown((d) => {
				for (const [id, tone] of Object.entries(TONES)) d.addOption(id, tone.name);
				d.addOption("random", "A different one each time")
					.setValue(s.tone)
					.onChange(async (v) => {
						await update({ tone: v as ToneChoice });
						sounds.preview();
					});
			})
			.addExtraButton((b) => b.setIcon("volume-2").setTooltip("Listen").onClick(() => sounds.preview()));
		this.slider(el, "Volume", "", [10, 100, 10], s.volume, (v) => update({ volume: v }));
	}

	private slider(el: HTMLElement, name: string, desc: string, [min, max, step]: [number, number, number], value: number, change: (v: number) => Promise<void>) {
		new Setting(el)
			.setName(name)
			.setDesc(desc)
			.addSlider((sl) => sl.setLimits(min, max, step).setValue(value).onChange(change));
	}
}
