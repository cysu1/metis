import type { ToneChoice } from "./sound";

export interface Settings {
	/** Ollama model; empty = the best one that fits this computer. */
	localModel: string;
	/** Path to Claude Code; empty = look in the usual places. */
	claudePath: string;
	/** Claude model (opus, sonnet, haiku); empty = what Claude Code uses by default. */
	model: string;
	/** What Metis calls the person. */
	name: string;
	/** What the person wants Metis to be like, in their own words. */
	instructions: string;
	includeFolders: string;
	excludeFolders: string;
	/** Ideas per quiz. */
	quizNotes: number;
	/** Follow-up questions per quiz question. */
	followUps: number;
	/** Quiz questions and feedback are spoken by a voice of the system. */
	readAloud: boolean;
	/** Name of that voice; empty = the system's default. */
	voice: string;
	/** 1 is normal speed. */
	voiceRate: number;
	sound: boolean;
	/** Which sound a right answer makes. */
	tone: ToneChoice;
	/** 0–100 */
	volume: number;
	/** Show the moving form in conversations. */
	animation: boolean;
	/** The button with the form in the corner of every view. */
	metisButton: boolean;
}

/** How the last quiz about a note went, so that the next one can choose well. */
export interface QuizRecord {
	at: number;
	/** Not everything was right. */
	shaky: boolean;
}

export interface PluginData {
	settings: Settings;
	/** When the settings were last changed on any device. */
	settingsAt: number;
	/** By the path of the note. */
	quizzes: Record<string, QuizRecord>;
}

export const DEFAULT_SETTINGS: Settings = {
	localModel: "",
	claudePath: "",
	model: "",
	name: "",
	instructions: "",
	includeFolders: "",
	excludeFolders: "",
	quizNotes: 5,
	followUps: 1,
	readAloud: false,
	voice: "",
	voiceRate: 1,
	sound: true,
	tone: "bell",
	volume: 60,
	animation: true,
	metisButton: true,
};
