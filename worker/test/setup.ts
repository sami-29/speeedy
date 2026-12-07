import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll } from "vitest";
import { network } from "./network";

beforeAll(async () => {
	network.enable();
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());
