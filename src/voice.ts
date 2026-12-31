import type { Reading } from "./orb";

/**
 * Reading aloud in quizzes, with the voices the computer already has. It is off until someone
 * switches it on in the settings.
 */
export interface VoiceSettings {
	readAloud: boolean;
	/** Name of a system voice; empty = the system's default. */
	voice: string;
	/** 1 is normal speed. */
	voiceRate: number;
}

/** Removes Markdown so that nobody hears asterisks and brackets. */
export function spokenText(text: string): string {
	return text
		.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/[*_`#>]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** The installed voices that work without a network connection. */
export function listVoices(): SpeechSynthesisVoice[] {
	return (window.speechSynthesis?.getVoices() ?? []).filter((v) => v.localService).sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
}

/** Sentences pushed while the answer is still being written; `done` resolves when all were spoken or stop() was called. */
export interface SpeechQueue {
	push(sentence: string): void;
	end(): void;
	done: Promise<void>;
}

export class Speaker {
	/** Bumped by every stop(), so nothing that was queued before starts afterwards. */
	private turn = 0;
	private speaking = false;
	private wakers = new Set<() => void>();

	constructor(private settings: () => VoiceSettings) {}

	/** The system doesn't tell how its voice sounds, only that it speaks. */
	sound(): Reading | "unknown" | null {
		return this.speaking ? "unknown" : null;
	}

	/** Resolves when the text has been spoken or `stop()` cut it short; at once when reading aloud is off. */
	speak(text: string): Promise<void> {
		const queue = this.queue();
		queue.push(text);
		queue.end();
		return queue.done;
	}

	/** Speaks sentences as they arrive. */
	queue(): SpeechQueue {
		this.stop();
		const turn = this.turn;
		const items: string[] = [];
		let ended = false;
		let notify: (() => void) | null = null;
		const poke = () => {
			const n = notify;
			notify = null;
			n?.();
		};
		this.wakers.add(poke);
		const done = (async () => {
			for (let i = 0; turn === this.turn; i++) {
				while (i >= items.length && !ended && turn === this.turn) await new Promise<void>((r) => (notify = r));
				if (turn !== this.turn || i >= items.length) break;
				await this.say(items[i]);
			}
			this.wakers.delete(poke);
		})();
		return {
			push: (sentence) => {
				const text = spokenText(sentence);
				if (!text || turn !== this.turn) return;
				items.push(text);
				poke();
			},
			end: () => {
				ended = true;
				poke();
			},
			done,
		};
	}

	private say(text: string): Promise<void> {
		const { readAloud, voice, voiceRate } = this.settings();
		const synth = window.speechSynthesis;
		if (!readAloud || !synth) return Promise.resolve();
		return new Promise((resolve) => {
			const words = new SpeechSynthesisUtterance(text);
			const chosen = synth.getVoices().find((v) => v.name === voice);
			if (chosen) {
				words.voice = chosen;
				words.lang = chosen.lang;
			}
			words.rate = voiceRate;
			let ended = false;
			const over = () => {
				if (ended) return;
				ended = true;
				this.wakers.delete(over);
				this.speaking = false;
				resolve();
			};
			words.onend = words.onerror = over;
			// stop() must end the wait even where the system reports no end.
			this.wakers.add(over);
			this.speaking = true;
			synth.speak(words);
		});
	}

	stop() {
		this.turn++;
		if (this.speaking) window.speechSynthesis?.cancel();
		for (const wake of [...this.wakers]) wake();
	}
}
