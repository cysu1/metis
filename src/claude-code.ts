/**
 * Claude through Claude Code, the program the person has installed and signed in to themselves.
 * Metis starts it as it is and never sees, asks for or stores a login. Nothing here runs unless
 * they chose Claude as the model.
 */
import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { homedir, tmpdir } from "os";
import { delimiter } from "path";
import { Platform } from "obsidian";
import { PlainError } from "./errors";

/** The choices in the list of models; "" leaves it to Claude Code. */
export const CLAUDE_MODELS: { id: string; name: string }[] = [
	{ id: "", name: "Claude (default)" },
	{ id: "opus", name: "Claude Opus" },
	{ id: "sonnet", name: "Claude Sonnet" },
	{ id: "haiku", name: "Claude Haiku" },
];

export type Effort = "low" | "medium";
export interface Request {
	system: string;
	input: string;
	effort: Effort;
}

const TIMEOUT_MS = 5 * 60_000;

const candidates = () =>
	Platform.isWin
		? [`${homedir()}\\.local\\bin\\claude.exe`]
		: [`${homedir()}/.local/bin/claude`, `${homedir()}/.claude/local/claude`, "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude"];

/** The path from the settings, or the first usual place where Claude Code is. */
export function findClaude(configured: string): string | null {
	const path = configured.trim().replace(/^~(?=[\\/])/, homedir());
	if (path) return existsSync(path) ? path : null;
	return candidates().find((p) => existsSync(p)) ?? null;
}

/** Turns what Claude Code reports into advice the person can act on. */
export function claudeProblem(message: string): PlainError {
	if (/ENOENT/.test(message)) return new PlainError("Claude Code was not found. Check the path in the settings of Metis.");
	if (/oauth|authenticat|not logged in|log ?in|session expired|\b401\b/i.test(message)) return new PlainError("Claude Code is not signed in. Open the terminal, run “claude” and sign in, then try again here.");
	if (/rate limit|usage limit|hit your limit|\b429\b/i.test(message)) return new PlainError("You have reached the usage limit of your Claude plan. Try again later, or choose a model on this computer.");
	if (/overloaded|\b529\b/i.test(message)) return new PlainError("Claude is overloaded right now. Try again in a minute.");
	return new PlainError(`Claude Code says: ${message.trim().split("\n").slice(-3).join(" ").slice(0, 300) || "nothing"}`);
}

interface Line {
	type?: string;
	is_error?: boolean;
	result?: string;
	structured_output?: unknown;
	event?: { delta?: { type?: string; text?: string } };
}

/** Reads the lines Claude Code writes while it works, fed in pieces of any size. */
export class LineReader {
	private rest = "";
	text = "";
	result: Line | null = null;
	constructor(private onText: (delta: string) => void) {}

	feed(piece: string) {
		this.rest += piece;
		for (let i; (i = this.rest.indexOf("\n")) >= 0; ) {
			const line = this.rest.slice(0, i).trim();
			this.rest = this.rest.slice(i + 1);
			if (!line.startsWith("{")) continue;
			let data: Line;
			try {
				data = JSON.parse(line) as Line;
			} catch {
				continue;
			}
			const delta = data.type === "stream_event" && data.event?.delta?.type === "text_delta" ? (data.event.delta.text ?? "") : "";
			if (delta) this.say(delta);
			if (data.type !== "result") continue;
			this.result = data;
			// An older Claude Code may not stream; then the whole reply comes at the end.
			if (!data.is_error && !this.text && data.result) this.say(data.result);
		}
	}

	private say(piece: string) {
		this.text += piece;
		this.onText(piece);
	}
}

/** Everything Metis has started and that is still running. */
const working = new Set<ChildProcess>();
/** When Metis is switched off, nothing may go on in the background. */
export const stopClaude = () => working.forEach((c) => c.kill());

export class ClaudeCode {
	private mine = new Set<ChildProcess>();

	constructor(
		private bin: string,
		private model: string,
	) {}

	/** Nobody waits for these answers any more; they would only use up the plan. */
	cancel() {
		for (const c of this.mine) c.kill();
	}

	/** Runs Claude Code once; `input` goes through stdin, so notes never stand in the list of processes. */
	private run(args: string[], input: string, onData: (piece: string) => void): Promise<{ code: number | null; err: string }> {
		return new Promise((resolve, reject) => {
			const env = { ...process.env };
			// Apps get a shorter PATH than the terminal; without this, Claude Code may miss its own parts.
			if (!Platform.isWin) env.PATH = [`${homedir()}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin", env.PATH ?? "/usr/bin:/bin"].join(delimiter);
			const child = spawn(this.bin, args, { cwd: tmpdir(), env, windowsHide: true });
			working.add(child);
			this.mine.add(child);
			const over = () => {
				window.clearTimeout(timer);
				working.delete(child);
				this.mine.delete(child);
			};
			let err = "";
			const timer = window.setTimeout(() => {
				child.kill();
				reject(new PlainError("Claude took too long. Try again."));
			}, TIMEOUT_MS);
			// Otherwise a letter that is cut between two pieces breaks.
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", onData);
			child.stderr.on("data", (d: string) => (err += d));
			child.on("error", (e) => {
				over();
				reject(claudeProblem(e.message));
			});
			child.on("close", (code) => {
				over();
				resolve({ code, err });
			});
			// It may have ended before it read everything; "close" says why.
			child.stdin.on("error", () => undefined);
			child.stdin.end(input);
		});
	}

	private args({ system, effort }: Request, tools: string[]): string[] {
		const args = ["-p", "Follow your instructions for what stands on stdin.", "--system-prompt", system, "--tools", tools.join(","), "--effort", effort, "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config"];
		if (tools.length) args.push("--allowedTools", ...tools);
		if (this.model) args.push("--model", this.model);
		return args;
	}

	/** Hands out the reply while it is being written, and resolves with all of it. */
	async stream(request: Request, onText: (delta: string) => void): Promise<string> {
		const reader = new LineReader(onText);
		const { code, err } = await this.run([...this.args(request, []), "--output-format", "stream-json", "--verbose", "--include-partial-messages"], request.input, (d) => reader.feed(d));
		reader.feed("\n");
		if (reader.result?.is_error) throw claudeProblem(reader.result.result ?? err);
		if (!reader.text) throw claudeProblem(err || `it ended with code ${code}`);
		return reader.text;
	}

	private async once(request: Request, tools: string[], more: string[] = []): Promise<Line> {
		let out = "";
		const { code, err } = await this.run([...this.args(request, tools), "--output-format", "json", ...more], request.input, (d) => (out += d));
		let reply: Line;
		try {
			reply = JSON.parse(out) as Line;
		} catch {
			throw claudeProblem(err || out || `it ended with code ${code}`);
		}
		if (reply.is_error) throw claudeProblem(reply.result ?? err);
		return reply;
	}

	/** A reply that follows a JSON schema; the caller still checks it. */
	async json(request: Request, schema: unknown): Promise<unknown> {
		// Its validator doesn't know the address of the schema version that zod adds.
		const { $schema: _, ...plain } = schema as Record<string, unknown>;
		return (await this.once(request, [], ["--json-schema", JSON.stringify(plain)])).structured_output;
	}

	/** A reply for which Claude may search the web. */
	async search(request: Request): Promise<string> {
		const { result } = await this.once(request, ["WebSearch", "WebFetch"]);
		if (!result) throw new PlainError("Claude gave no answer. Try again.");
		return result.trim();
	}

	/** Says how Claude Code is signed in, e.g. "claude.ai (name@example.com)". */
	async status(): Promise<string> {
		let out = "";
		const { err } = await this.run(["auth", "status"], "", (d) => (out += d));
		let s: { loggedIn?: boolean; authMethod?: string; email?: string };
		try {
			s = JSON.parse(out) as typeof s;
		} catch {
			throw claudeProblem(err || out);
		}
		if (!s.loggedIn) throw claudeProblem("not logged in");
		return `${s.authMethod ?? "signed in"}${s.email ? ` (${s.email})` : ""}`;
	}
}
