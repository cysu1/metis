import { readFileSync } from "fs";
import esbuild from "esbuild";

// Writes main.js next to manifest.json and styles.css, the three files Obsidian loads.
const watch = process.argv.includes("--watch");
// Stays readable in the built file: who made it, under which license, and the notice zod asks for.
const zod = readFileSync("node_modules/zod/LICENSE", "utf8").trim();
const banner = { js: `/*!\nMetis - Copyright (c) 2026 Cyril Marti - https://github.com/cysu1/metis\nPolyForm Noncommercial License 1.0.0, see LICENSE. Commercial use needs permission.\n\nContains zod:\n${zod}\n*/` };
const ctx = await esbuild.context({
	banner,
	entryPoints: ["src/main.ts"],
	bundle: true,
	format: "cjs",
	platform: "browser",
	target: "es2022",
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", "child_process", "fs", "os", "path"],
	outfile: "main.js",
	minify: !watch,
	sourcemap: watch ? "inline" : false,
	logLevel: "info",
});
if (watch) await ctx.watch();
else {
	await ctx.rebuild();
	await ctx.dispose();
}
