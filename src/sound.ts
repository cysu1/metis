/** Small synthesized feedback sounds — no audio files, just Web Audio. */

type Kind = "correct" | "done";

// Note frequencies (Hz).
const G4 = 392;
const C5 = 523.25;
const D5 = 587.33;
const E5 = 659.25;
const G5 = 783.99;
const A5 = 880;
const B5 = 987.77;
const C6 = 1046.5;
const E6 = 1318.51;
const G6 = 1567.98;

/** Overtones of an instrument: multiple of the note, loudness, share of the length it rings. */
type Partials = readonly (readonly [mult: number, level: number, ring: number])[];

const BELL: Partials = [[1, 1, 1], [2.01, 0.25, 0.4], [3, 0.08, 0.25]];
const MARIMBA: Partials = [[1, 1, 1], [3.93, 0.32, 0.22], [9.2, 0.07, 0.08]];
const HARP: Partials = [[1, 1, 1], [2, 0.42, 0.6], [3, 0.2, 0.4], [4, 0.1, 0.25]];
const WOOD: Partials = [[1, 1, 1], [2.57, 0.5, 0.5], [4.1, 0.18, 0.3]];
/** Two almost equal tones per partial beat against each other: the slow shimmer of a bowl. */
const BOWL: Partials = [[1, 1, 1], [1.006, 0.7, 1], [2.71, 0.4, 0.6], [2.725, 0.25, 0.6], [5.15, 0.1, 0.25]];

/** One note: soft start against clicks, then it dies away. */
function note(ctx: BaseAudioContext, out: AudioNode, partials: Partials, freq: number, start: number, length: number, level = 1, type: OscillatorType = "sine", glide = 1) {
	for (const [mult, loud, ring] of partials) {
		const osc = ctx.createOscillator();
		const env = ctx.createGain();
		const end = start + length * ring;
		osc.type = type;
		osc.frequency.setValueAtTime(freq * mult, start);
		if (glide !== 1) osc.frequency.exponentialRampToValueAtTime(freq * mult * glide, start + length * 0.45);
		env.gain.setValueAtTime(0, start);
		env.gain.linearRampToValueAtTime(level * loud, start + 0.006);
		env.gain.exponentialRampToValueAtTime(0.0001, end);
		osc.connect(env).connect(out);
		osc.start(start);
		osc.stop(end + 0.05);
	}
}

/** Takes the edge off bright waveforms. */
function soft(ctx: BaseAudioContext, out: AudioNode, cutoff: number): AudioNode {
	const filter = ctx.createBiquadFilter();
	filter.type = "lowpass";
	filter.frequency.value = cutoff;
	filter.connect(out);
	return filter;
}

type Play = (ctx: BaseAudioContext, out: AudioNode, t: number) => void;

/** The sounds for a right answer. The levels are set so that all are about equally loud. */
export const TONES = {
	bell: { name: "Bell", play: (c, o, t) => [A5, E6].forEach((f, i) => note(c, o, BELL, f, t + i * 0.09, 0.5 + i * 0.2)) },
	marimba: { name: "Marimba", play: (c, o, t) => [G5, C6, E6].forEach((f, i) => note(c, o, MARIMBA, f, t + i * 0.08, 0.38)) },
	harp: { name: "Harp", play: (c, o, t) => [C5, E5, G5, C6, E6].forEach((f, i) => note(c, o, HARP, f, t + i * 0.055, 0.9)) },
	coin: { name: "Coin", play: (c, o, t) => ((o = soft(c, o, 5200)), note(c, o, [[1, 1, 1]], B5, t, 0.09, 1, "square"), note(c, o, [[1, 1, 1]], E6, t + 0.08, 0.55, 1, "square")) },
	drop: { name: "Drop", play: (c, o, t) => (note(c, o, [[1, 1, 1]], D5, t, 0.16, 1, "sine", 2.1), note(c, o, [[1, 1, 1]], G5, t + 0.12, 0.22, 1, "sine", 2)) },
	wood: { name: "Wood", play: (c, o, t) => (note(c, o, WOOD, G5, t, 0.1), note(c, o, WOOD, C6, t + 0.11, 0.16)) },
	bowl: { name: "Singing bowl", play: (c, o, t) => note(c, o, BOWL, G4, t, 1.8) },
	fanfare: { name: "Fanfare", play: (c, o, t) => ((o = soft(c, o, 2600)), ([[G4, 0, 0.16], [C5, 0.1, 0.16], [E5, 0.2, 0.16], [G5, 0.3, 0.7]] as const).forEach(([f, at, l]) => note(c, o, [[1, 1, 1], [1.004, 0.6, 1]], f, t + at, l, 1, "sawtooth"))) },
	sparkle: { name: "Sparkle", play: (c, o, t) => [E6, G6, C6 * 2, G6, E6 * 2].forEach((f, i) => note(c, o, BELL, f, t + i * 0.06, 0.45)) },
} satisfies Record<string, { name: string; play: Play }>;

type Tone = keyof typeof TONES;
/** "random" plays another sound each time. */
export type ToneChoice = Tone | "random";

/** Loudness per sound, measured so that none jumps out. */
export const LEVEL: Record<Tone, number> = { bell: 1, marimba: 1, harp: 0.58, coin: 0.75, drop: 1.5, wood: 1.4, bowl: 0.62, fanfare: 0.85, sparkle: 0.75 };

export class Sounds {
	private ctx: AudioContext | null = null;
	private last: Tone | null = null;

	constructor(private settings: () => { sound: boolean; volume: number; tone: ToneChoice }) {}

	play(kind: Kind) {
		if (this.settings().sound) this.start(kind);
	}

	/** In the settings: plays the chosen sound even while sounds are switched off. */
	preview() {
		this.start("correct");
	}

	private start(kind: Kind) {
		const { volume } = this.settings();
		if (volume <= 0) return;
		this.ctx ??= new AudioContext();
		const ctx = this.ctx;
		if (ctx.state === "suspended") void ctx.resume();

		const out = ctx.createGain();
		out.connect(ctx.destination);
		const t = ctx.currentTime + 0.01;
		const loud = (volume / 100) * 0.35;

		if (kind === "correct") {
			const tone = this.pick();
			out.gain.value = loud * LEVEL[tone];
			TONES[tone].play(ctx, out, t);
		} else {
			// Rising major arpeggio for finishing a session.
			out.gain.value = loud;
			[C5, E5, G5, C6].forEach((f, i) => note(ctx, out, BELL, f, t + i * 0.1, i === 3 ? 1.1 : 0.45));
		}
	}

	private pick(): Tone {
		const { tone } = this.settings();
		if (tone !== "random") return tone in TONES ? tone : "bell";
		const others = (Object.keys(TONES) as Tone[]).filter((x) => x !== this.last);
		return (this.last = others[Math.floor(Math.random() * others.length)]);
	}

	close() {
		void this.ctx?.close();
		this.ctx = null;
	}
}
