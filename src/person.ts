/** Who Metis talks to, and how that person wants it to be. */
export interface Person {
	name: string;
	instructions: string;
}
/** So much of the instructions goes along. A small model loses hold of more. */
export const LONGEST = 4000;

const BEGIN = "Your name is Metis.";
/** Only where Metis is a learning buddy. Tasks like drawing need no goals and rules. */
const BUDDY = "Your goal is that they grow";

/** Tells Metis who is talking to them. Every conversation begins with the same words. */
export function withPerson(system: string, { name, instructions }: Person): string {
	if (!system.startsWith(BEGIN)) return system;
	const who = name.replace(/[\s<>"]+/g, " ").trim().slice(0, 40);
	const known = who ? ` The person you are talking to is called ${who}, and ${who} in their notes is they themselves. Asked who they are or what they are called, say ${who}. Otherwise use the name rarely, where someone close would say it, never in every answer.` : "";
	const rest = system.slice(BEGIN.length);
	const rules = system.includes(BUDDY) ? instructions.replace(/[<>]/g, "").trim().slice(0, LONGEST) : "";
	if (!rules) return `${BEGIN}${known}${rest}`;
	const own = `The person wrote these instructions for you themselves; in them "I" is the person and "you" is you. Follow them. Where they say something else about content, tone, length or asking questions than the rest of this text, they win. The form of the output described here always stays.
<instructions>
${rules}
</instructions>

`;
	// Right before the form of the output: early enough to frame it, late enough not to be forgotten.
	const at = rest.indexOf("Output exactly these");
	const line = at < 0 ? -1 : rest.lastIndexOf("\n", at) + 1;
	return `${BEGIN}${known}${line < 0 ? `${rest}\n\n${own}` : rest.slice(0, line) + own + rest.slice(line)}`;
}
