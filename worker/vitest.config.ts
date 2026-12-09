import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// A fake PostHog host and token: no test ever reaches the real one.
				bindings: {
					POSTHOG_HOST: "https://posthog.test",
					POSTHOG_PROJECT_TOKEN: "phc_test_token",
					BUTTONDOWN_HOST: "https://buttondown.test",
					BUTTONDOWN_API_TOKEN: "bd_test_token",
					AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789abcdef",
					TURNSTILE_SECRET_KEY: "turnstile_test_secret",
					// A fake Polar: test/billing.test.ts answers for it.
					POLAR_API_HOST: "https://polar.test",
					POLAR_ACCESS_TOKEN: "polar_test_token",
					// A fake Stripe: test/billing-contract.test.ts answers for it.
					STRIPE_API_HOST: "https://stripe.test",
					STRIPE_SECRET_KEY: "sk_test_0123456789",
					STRIPE_WEBHOOK_SECRET: "whsec_stripe_test_secret_0123456789",
					// A fake Modal voice server: test/voice.test.ts answers for it.
					VOICE_SERVER_URL: "https://modal.test/speak",
					MODAL_KEY: "modal_test_key",
					MODAL_SECRET: "modal_test_secret",
					OWNER_EMAIL: "owner@speeedy.app",
					// Checkout open, as on a preview; test/billing.test.ts closes it to test the gate.
					CHECKOUT_OPEN: "true",
					POLAR_WEBHOOK_SECRET: `whsec_${Buffer.from("polar-webhook-test-key-0123456789").toString("base64")}`,
					// The D1 migrations, applied to a fresh database before each test file.
					TEST_MIGRATIONS: await readD1Migrations(
						path.join(__dirname, "migrations"),
					),
				},
			},
		})),
	],
	test: {
		// The first request in a file starts posthog-node and the fake network; a busy
		// machine can take longer than the 5 s default.
		testTimeout: 15_000,
		setupFiles: ["./test/setup.ts"],
	},
});
