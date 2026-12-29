// Bindings that exist only in tests (vitest.config.ts).
declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
	}
}

// Vite's `import.meta.glob`, which the tests use to read the Worker's own source as text.
interface ImportMeta {
	glob(
		pattern: string,
		options: { query: "?raw"; import: "default"; eager: true },
	): Record<string, string>;
}
