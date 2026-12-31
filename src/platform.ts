import { Platform } from "obsidian";

/** Obsidian's touch layout, also when the desktop app emulates a phone. */
export const TOUCH = Platform.isMobile;

/** The element an event came from; it may live in another window, so only `instanceOf` tells what it is. */
export const nodeOf = (e: Event): Node | null => e.target as Node | null;
