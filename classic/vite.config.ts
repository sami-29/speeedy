import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import {
	RETIREMENT_DATE_FLAG,
	RETIREMENT_DATE_META,
	validRetirementDate,
} from "./src/banner/retirement-date.ts";

// Speeedy 1.x, served at /classic/ on the same origin as 2.0 (see docs/classic.md). The base path
// also scopes the service worker to /classic/ (the worker and its registration script are
// emitted under the base), so 2.0's worker keeps /.
export const CLASSIC_BASE = "/classic/";

export default defineConfig({
	base: CLASSIC_BASE,
	plugins: [
		{
			name: "classic-retirement-date",
			transformIndexHtml() {
				return [
					{
						tag: "meta",
						// The default would put it ahead of the charset declaration.
						injectTo: "head",
						attrs: {
							name: RETIREMENT_DATE_META,
							content: validRetirementDate(process.env[RETIREMENT_DATE_FLAG]),
						},
					},
				];
			},
		},
		tailwindcss(),
		VitePWA({
			registerType: "autoUpdate",
			// Don't inject the manifest — we manage public/manifest.webmanifest ourselves
			manifest: false,
			workbox: {
				// Cache app shell and all static assets
				globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
				// Large PDF/DOCX/EPUB chunks are lazy-loaded; cache them separately
				maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
			},
		}),
	],
	build: {
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (id.includes("pdfjs-dist")) return "pdf";
					if (id.includes("mammoth")) return "mammoth";
					if (id.includes("jszip")) return "jszip";
					if (id.includes("html-to-image")) return "html-to-image";
					if (
						id.includes("node_modules/lit") ||
						id.includes("node_modules/@lit")
					)
						return "lit";
				},
			},
		},
		chunkSizeWarningLimit: 500,
	},
});
