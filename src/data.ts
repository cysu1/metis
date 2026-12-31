import { DEFAULT_SETTINGS, type PluginData, type QuizRecord, type Settings } from "./types";

/** Saved data with every field present, and without fields nobody knows any more. */
export function normalize(saved: Partial<PluginData> | null): PluginData {
	const settings = { ...DEFAULT_SETTINGS };
	const known = (saved?.settings ?? {}) as Partial<Settings>;
	for (const key of Object.keys(settings) as (keyof Settings)[]) if (typeof known[key] === typeof settings[key]) Object.assign(settings, { [key]: known[key] });
	return { settings, settingsAt: saved?.settingsAt ?? 0, quizzes: saved?.quizzes ?? {} };
}

/** Takes over what another device saved: newer settings, and per note the later quiz. True when this device knew something the other didn't. */
export function takeOver(mine: PluginData, theirs: PluginData): boolean {
	const ahead = mine.settingsAt > theirs.settingsAt || Object.entries(mine.quizzes).some(([path, q]) => q.at > (theirs.quizzes[path]?.at ?? 0));
	// The settings object stays the same one, so an open settings tab keeps writing to the right place.
	if (theirs.settingsAt > mine.settingsAt) {
		Object.assign(mine.settings, theirs.settings);
		mine.settingsAt = theirs.settingsAt;
	}
	for (const [path, q] of Object.entries(theirs.quizzes)) if (q.at > (mine.quizzes[path]?.at ?? 0)) mine.quizzes[path] = q;
	return ahead;
}

const DAY = 86_400_000;
/** How much a note wants to be asked about: what was shaky first, then what was never or long ago asked about. */
export function urgency(q: QuizRecord | undefined, now = Date.now()): number {
	if (!q) return 1;
	const days = Math.max(0, now - q.at) / DAY;
	return q.shaky ? 1 + Math.min(1, days) : Math.min(1, days / 14);
}
