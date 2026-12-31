/** What the tested modules need of Obsidian; the package itself holds only types. */
export const Platform = { isMacOS: true, isWin: false, isMobile: false };
export const requestUrl = () => Promise.reject(new Error("no network in tests"));
