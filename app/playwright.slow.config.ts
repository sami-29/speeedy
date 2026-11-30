// Temporary and uncommitted: the same config with a longer wait for the build, for a machine
// that other builds have loaded.
import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

export default defineConfig({
	...base,
	webServer: { ...(base.webServer as object), timeout: 900_000 } as never,
});
