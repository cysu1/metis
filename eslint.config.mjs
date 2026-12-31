import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	globalIgnores(["node_modules", "build", "test", "main.js", "esbuild.config.mjs"]),
	...obsidianmd.configs.recommended,
	{ languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["eslint.config.*", "test/*.ts"] } } } },
	// Obsidian 1.16 deprecated the `.instanceOf()` helper in favour of native `instanceof`
	// (which is now cross-window safe). This local plugin version still prefers the old helper,
	// so turn the rule off to match current Obsidian guidance.
	{ rules: { "obsidianmd/prefer-instanceof": "off" } },
]);
