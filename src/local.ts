/**
 * Metis on this computer: an open model that runs in Ollama. Nothing here leaves the computer. Only
 * models whose files lie on this computer are used; Ollama can also pass requests on to its own
 * servers ("cloud" models), and those are refused.
 */
import { spawn } from "child_process";
import { existsSync } from "fs";
import { totalmem } from "os";
import { Platform } from "obsidian";
import { z } from "zod";
import { ClaudeClient } from "./claude";
import { withPerson } from "./person";
import { PlainError } from "./errors";
import { SHAPES, ShapeReader, type ShapeName } from "./shapes";

const HOST = "http://127.0.0.1:11434";
/**
 * Ollama on this computer. Streaming is required here: answers appear word by word, the download shows
 * progress, and the idle timeout reads the open stream. Obsidian's requestUrl returns the whole body at
 * once and cannot stream, so the streaming fetch stays. The address is 127.0.0.1; nothing crosses the network.
 */
const ollama = (path: string, init?: RequestInit) => window.fetch(`${HOST}${path}`, init);
const APP = "/Applications/Ollama.app";
const GB = 1024 ** 3;
/** A model stays in memory this long after its last answer. */
const KEEP = "20m";
/** Reading a long note takes a slower Mac a while before the first word comes. */
const SILENCE_MS = 4 * 60_000;

export interface LocalModel {
	name: string;
	/** Bytes; it needs a little more than that in memory. */
	size: number;
	/** Always reasons in silence before it answers, which takes minutes and can't be switched off. */
	slow?: boolean;
}

/** Good at following the answer format, quick ones first. */
const PREFERRED = [/^gemma4:(26b|latest-26b)/, /^qwen3\.8/, /^gemma4:31b/, /^qwen3\.6/, /^gemma4:12b/, /^qwen3\.5/, /^gemma4/, /^(qwen|gemma|mistral|gpt-oss|llama)/];
const rank = (name: string) => {
	const i = PREFERRED.findIndex((p) => p.test(name));
	// Models made for pictures come last.
	return (i < 0 ? PREFERRED.length : i) + (/-vl|vision/.test(name) ? 20 : 0);
};

export const memoryGb = () => Math.round((totalmem?.() ?? 0) / GB);
/** A Mac lends the model about three quarters of its memory, and what is read and written needs a few GB besides the model. Beyond that Ollama crashes in the middle of an answer. */
export const fits = (m: LocalModel, gb = memoryGb()) => !gb || m.size / GB <= Math.max(3.5, gb * 0.72 - 3.5);
const usable = (m: LocalModel, gb = memoryGb()) => !m.slow && fits(m, gb);

/** What to download when nothing is there: name and download size. */
export function suggestion(gb = memoryGb()): { name: string; gb: number } {
	if (gb >= 32) return { name: "gemma4:26b", gb: 18 };
	if (gb >= 16) return { name: "qwen3.5:9b", gb: 7 };
	return { name: "qwen3.5:4b", gb: 4 };
}

/** The model that is used when none was chosen. */
export function bestModel(models: LocalModel[], gb = memoryGb()): LocalModel | undefined {
	const by = (a: LocalModel, b: LocalModel) => rank(a.name) - rank(b.name) || b.size - a.size;
	return models.filter((m) => usable(m, gb)).sort(by)[0] ?? [...models].sort((a, b) => a.size - b.size)[0];
}

/** The chosen model, unless it can't work here and another one can. */
export function modelFor(chosen: string, models: LocalModel[], gb = memoryGb()): LocalModel | undefined {
	const best = bestModel(models, gb);
	const wanted = models.find((m) => m.name === chosen);
	return wanted && (usable(wanted, gb) || !best || !usable(best, gb)) ? wanted : best;
}

interface Tag {
	name: string;
	size?: number;
	remote_host?: string;
	remote_model?: string;
	capabilities?: string[];
}
/** Leaves out everything that would be answered elsewhere, and models that don't write text. */
export const onThisComputer = (tags: Tag[]): LocalModel[] =>
	tags
		.filter((t) => !t.remote_host && !t.remote_model && !/cloud/i.test(t.name) && (t.size ?? 0) > 50_000_000)
		.filter((t) => (t.capabilities ? t.capabilities.includes("completion") : !/embed/i.test(t.name)))
		.map((t) => ({ name: t.name, size: t.size ?? 0 }));

async function tags(): Promise<LocalModel[]> {
	const res = await ollama("/api/tags");
	if (!res.ok) throw new Error(`Ollama ${res.status}`);
	const models = onThisComputer(((await res.json()) as { models?: Tag[] }).models ?? []);
	return Promise.all(models.map(async (m) => ({ ...m, slow: await reasons(m) })));
}

const known = new Map<string, boolean>();
/** Whether a model can't answer without reasoning first. Ollama says which settings it knows. */
async function reasons(m: LocalModel): Promise<boolean> {
	const key = `${m.name} ${m.size}`;
	const before = known.get(key);
	if (before !== undefined) return before;
	try {
		const res = await ollama("/api/show", { method: "POST", body: JSON.stringify({ model: m.name }) });
		const about = (await res.json()) as { thinking?: { values?: unknown[] }; renderer?: string };
		const always = /-thinking$/.test(about.renderer ?? "") || (!!about.thinking?.values?.length && !about.thinking.values.includes(false));
		known.set(key, always);
		return always;
	} catch {
		return false;
	}
}

/** Only on macOS is it known where Ollama lies, so only there Metis can start it. */
export const hasOllama = () => Platform.isMacOS && existsSync(APP);

/** The models on this computer. On a Mac, starts Ollama in the background when it isn't running. */
export async function localModels(): Promise<LocalModel[]> {
	try {
		return await tags();
	} catch {
		if (!hasOllama()) throw new PlainError(Platform.isMacOS ? "To answer on this computer, Metis needs Ollama, free from ollama.com. Or choose Claude as the model." : "Ollama isn't running. Start it, or install it free from ollama.com. Or choose Claude as the model.");
	}
	spawn("/usr/bin/open", ["-g", "-j", "-a", APP]).on("error", () => undefined);
	for (let i = 0; i < 40; i++) {
		await new Promise((r) => window.setTimeout(r, 500));
		try {
			return await tags();
		} catch {
			// still starting
		}
	}
	throw new PlainError("Ollama doesn't start. Open it once by hand.");
}

/** Reads a reply that comes line by line, one JSON object each. */
async function lines(path: string, body: unknown, onLine: (line: Record<string, unknown>) => void, stop = new AbortController()) {
	let timer = 0;
	const alive = () => {
		window.clearTimeout(timer);
		timer = window.setTimeout(() => stop.abort(), SILENCE_MS);
	};
	alive();
	try {
		const res = await ollama(path, { method: "POST", body: JSON.stringify(body), signal: stop.signal });
		if (!res.ok || !res.body) {
			const text = await res.text();
			let message = text;
			try {
				message = (JSON.parse(text) as { error?: string }).error ?? text;
			} catch {
				// plain text
			}
			throw new PlainError(/memory/i.test(message) ? "The local model needs more memory than is free right now. Close other programs or choose a smaller model." : `The local model says: ${message.slice(0, 200)}`);
		}
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let rest = "";
		for (let part; !(part = await reader.read()).done; ) {
			alive();
			rest += decoder.decode(part.value, { stream: true });
			for (let i; (i = rest.indexOf("\n")) >= 0; ) {
				const line = rest.slice(0, i).trim();
				rest = rest.slice(i + 1);
				if (!line) continue;
				const data = JSON.parse(line) as Record<string, unknown>;
				if (data.error) throw new PlainError(`The local model says: ${(typeof data.error === "string" ? data.error : JSON.stringify(data.error)).slice(0, 200)}`);
				onLine(data);
			}
		}
	} catch (e) {
		if (e instanceof PlainError) throw e;
		throw new PlainError(stop.signal.aborted ? "The local model took too long. A smaller one answers faster." : "The connection to Ollama broke off.");
	} finally {
		window.clearTimeout(timer);
		// Closing the connection is what makes Ollama stop; otherwise it writes on for nobody and the next question waits.
		stop.abort();
	}
}

/** Downloads a model; `onProgress` gets 0 to 1. */
export async function download(name: string, onProgress: (share: number) => void) {
	const parts = new Map<string, [number, number]>();
	await lines("/api/pull", { model: name }, (l) => {
		if (typeof l.digest !== "string" || typeof l.total !== "number") return;
		parts.set(l.digest, [Number(l.completed ?? 0), l.total]);
		const [done, total] = [...parts.values()].reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]);
		onProgress(total ? done / total : 0);
	});
}

/** Small models would copy the placeholder instead of filling it, and also the worked example: asked about white space, it explained opportunity cost. */
const instructions = (system: string) => system.replace(/\nAn example of the right level\. Question:.*\n.*\n/, "").replace(/\n<(answer|reply|feedback)>\n/, "\n(your text)\n");

/** Who made an open model, so that Metis can say it when asked. */
const MAKERS: [RegExp, string][] = [[/^gemma/, "Google"], [/^qwen/, "Alibaba"], [/^(mistral|ministral|magistral)/, "Mistral AI"], [/^gpt-oss/, "OpenAI"], [/^llama/, "Meta"], [/^deepseek/, "DeepSeek"], [/^phi/, "Microsoft"]];
/** Takes the place of "built on Claude by Anthropic". Told only that it runs on their computer, a model called itself theirs. */
export function origin(model: string): string {
	const maker = MAKERS.find(([p]) => p.test(model))?.[1];
	return `running on the open language model ${model}${maker ? `, made by ${maker}` : ""}. The person did not make or train it; it only runs on their computer, and nothing they write leaves it. Asked which model you are, name exactly ${model}${maker ? ` by ${maker}` : ""}`;
}

/** What each choice came down to; "" is the automatic one. */
const used = new Map<string, string>();
export const usedModel = (chosen: string) => used.get(chosen);

/** The same tasks as with Claude, answered by the model on this computer. There is no way from here to Claude. */
export class LocalClient extends ClaudeClient {
	constructor(private chosen: string) {
		super(null);
	}

	/** Checked before every request, so that a model can't have been swapped for a cloud one. */
	async pick(): Promise<string> {
		const models = await localModels();
		if (!models.length) throw new PlainError("There is no model on this computer yet. Download one in the settings of Metis.");
		const model = modelFor(this.chosen, models)!;
		used.set(this.chosen, model.name);
		return model.name;
	}

	/** What a small model reads in a few seconds; every note more makes the person wait. */
	override readonly budget = { notes: 4, note: 1500, about: 8000 };
	override readonly reach = { notes: 8, note: 350 };
	private running = new Set<AbortController>();
	override cancel() {
		for (const r of this.running) r.abort();
	}

	/** Loads the model and has it read the instructions while the person is still typing. */
	protected override async prime(system: string) {
		await this.chat(instructions(system), "…", null, () => undefined, { longest: 1 }).catch(() => undefined);
	}

	private async chat(plain: string, content: string, format: unknown, onText: (delta: string) => void, { longest = 3000, freedom = 0.4 } = {}): Promise<string> {
		const system = withPerson(plain, ClaudeClient.person());
		const model = await this.pick();
		// Ollama cuts off what doesn't fit, silently. Three characters per token is on the safe side.
		const need = (system.length + content.length) / 3 + 3000;
		let text = "";
		let silent = 0;
		const stop = new AbortController();
		this.running.add(stop);
		await lines(
			"/api/chat",
			{
				model,
				messages: [
					{ role: "system", content: system.replace("built on Claude by Anthropic", origin(model)) },
					{ role: "user", content },
				],
				stream: true,
				think: false,
				keep_alive: KEEP,
				...(format ? { format } : {}),
				options: { num_ctx: need <= 16_384 ? 16_384 : need <= 32_768 ? 32_768 : 65_536, temperature: freedom, num_predict: longest },
			},
			(l) => {
				// A few words are harmless, a train of thought isn't.
				if ((l.message as { thinking?: string } | undefined)?.thinking && ++silent > 150) throw new PlainError(`${model} thinks for too long before it answers. Choose another model in the settings of Metis.`);
				const piece = (l.message as { content?: string } | undefined)?.content;
				if (!piece) return;
				text += piece;
				onText(piece);
			},
			stop,
		).finally(() => this.running.delete(stop));
		return text;
	}

	protected override stream(system: string, instruction: string, _effort: string, input: string, onText: (delta: string) => void, shape?: ShapeName): Promise<string> {
		// Models hold on to what they read last, so the task comes after the material.
		const task = `${input}\n\n${instruction}`;
		if (!shape) return this.chat(system, task, null, onText);
		return this.shaped(system, `${task} Reply as JSON: ${SHAPES[shape].explain} Write in the person's language.`, shape, onText);
	}

	private async shaped(system: string, content: string, shape: ShapeName, onText: (delta: string) => void): Promise<string> {
		let text = "";
		const reader = new ShapeReader(SHAPES[shape], (piece) => {
			text += piece;
			onText(piece);
		});
		await this.chat(instructions(system), content, SHAPES[shape].format, (d) => reader.feed(d), { longest: shape === "plan" ? 3000 : 1200, freedom: shape === "explain" || shape === "plain" || shape === "judge" ? 0.2 : 0.4 });
		try {
			reader.finish();
		} catch {
			// It broke off after the reply: that still stands, only the suggestions are missing.
			if (!text.trim()) throw new PlainError("The local model gave no usable answer. A larger one does this better.");
		}
		return text;
	}

	protected override async ask<T>(schema: z.ZodType<T>, system: string, instruction: string, input: string): Promise<T> {
		const { $schema: _, ...format } = z.toJSONSchema(schema);
		for (let attempt = 0; attempt < 2; attempt++) {
			const raw = await this.chat(system, `${input}\n\n${instruction}`, format, () => undefined, { longest: 8000 });
			try {
				const result = schema.safeParse(JSON.parse(raw));
				if (result.success) return result.data;
			} catch {
				// not JSON; once more
			}
		}
		throw new PlainError("The local model gave no usable answer. A larger one does this better.");
	}

	override connect(...args: Parameters<ClaudeClient["connect"]>): Promise<void> {
		return this.connectAtOnce(...args);
	}

	override factCheck(): Promise<string> {
		return Promise.reject(new PlainError("The fact check searches the web, so it only works with Claude."));
	}
}
