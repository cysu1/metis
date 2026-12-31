/** Short messages in a quiz that are a command rather than an answer. */

export type Command = "repeat" | "skip" | "end" | "show";

const PICTURE = "(picture|image|gif|drawing|sketch|animation|diagram|chart)";
const COMMANDS: [Command, RegExp][] = [
	["repeat", /^(repeat (that|it|the question)|say (that|it) again)$/],
	["skip", /^(next( one| question)?|skip( it| this| this one)?)$/],
	["end", /^(stop|quit|(end|stop|quit|finish) (the |this )?quiz)$/],
	["show", new RegExp(`^(show (it to )?me( (a|the) ${PICTURE})?|draw (it|that|this|a picture)( for me)?)$`)],
];

/** Real answers are never mistaken for a command. */
export function command(text: string): Command | null {
	const words = text
		.toLowerCase()
		.replace(/[^a-z\s]/g, " ")
		.split(/\s+/)
		.filter((w) => w && w !== "please")
		.join(" ");
	if (!words || words.split(" ").length > 6) return null;
	return COMMANDS.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

/** Does a message to Metis order a picture? Questions about pictures ("What makes a good picture?") don't. */
export function wantsDrawing(text: string): boolean {
	if (command(text) === "show") return true;
	const t = text.toLowerCase();
	// "How do I make a chart?" wants to be told, not to be drawn something.
	if (/^\W*(how|what|why|when|where|which|who)\b/.test(t)) return false;
	return (
		/(^|[.!?,]\s*|\b(and|please|then|(can|could|would) you( please)?) )(draw|sketch|illustrate)\b/.test(t) ||
		new RegExp(`\\b(show|make|give|create)( me| us)? (an?|the|some|another)( \\w+)? ${PICTURE}\\b`).test(t)
	);
}
