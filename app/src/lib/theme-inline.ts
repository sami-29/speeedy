import { build } from "vite";

// Bundle the same reader and colour rules as the hydrated app once at prerender.
// The result runs synchronously inside the existing, CSP-hashed head script.
const result = await build({
	configFile: false,
	logLevel: "silent",
	build: {
		write: false,
		lib: {
			entry: "src/lib/theme-first-paint.ts",
			name: "theme",
			formats: ["iife"],
		},
	},
});
const built = Array.isArray(result) ? result[0] : result;
const code = built && "output" in built ? built.output[0]?.code : undefined;
if (!code) throw new Error("Missing first-paint theme script");
const script: string = code;

export function withThemeScript(html: string, appRoute = true): string {
	return html.replace("/*speeedy-theme*/", () => (appRoute ? script : ""));
}
