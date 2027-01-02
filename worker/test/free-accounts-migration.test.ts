// Verifies the real production migration order (ticket 158):
// Live D1 already has 0001..0013, 0015 and 0016. 0014, 0017, 0018 and 0019 are applied later
// while the live 2.0 Worker is still running. Existing Accounts (Plus or free, with or
// without surviving Sign-ins) must never be deleted because a new column starts empty, and
// the live Worker's SQL must keep working against the migrated schema.
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { sweepAuth } from "../src/auth";
import { runDailyLifecycle } from "../src/lifecycle";

const DAY_MS = 24 * 60 * 60 * 1000;

async function resetDb() {
	const { results } = await env.DB.prepare(
		`SELECT type, name FROM sqlite_master
		 WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
		   AND type IN ('trigger', 'view', 'table')`,
	).all<{ type: string; name: string }>();
	// Drop triggers and views first, then child tables before parent tables (auth_accounts last).
	const tables = results
		.filter((r) => r.type === "table")
		.sort((a, b) =>
			a.name === "auth_accounts" ? 1 : b.name === "auth_accounts" ? -1 : 0,
		);
	const ordered = [
		...results.filter((r) => r.type === "trigger"),
		...results.filter((r) => r.type === "view"),
		...tables,
	];
	for (const row of ordered) {
		await env.DB.prepare(
			`DROP ${row.type.toUpperCase()} IF EXISTS "${row.name}"`,
		).run();
	}
}

beforeEach(async () => {
	await resetDb();
});

describe("production migration order (tickets 158, 159 and 160)", () => {
	it("applies 0014, 0017, 0018, 0019 and 0020 over live data and keeps the 2.0 Worker queries working", async () => {
		// 1. Live D1 schema (0001..0013, 0015, 0016).
		const live = env.TEST_MIGRATIONS.filter(
			({ name }) => name < "0017" && !name.startsWith("0014_"),
		);
		expect(live).toHaveLength(15);
		await applyD1Migrations(env.DB, live);

		const now = Date.now();
		// Include data in the two migrations already deployed after the gap.
		await env.DB.batch([
			// Active Plus with an active Sign-in used 10 days ago.
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('plus_with_signin', 'p1@example.com', ?1)",
			).bind(now - 90 * DAY_MS),
			env.DB.prepare(
				"INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface) VALUES ('s_p1', 'plus_with_signin', ?1, ?2, 'web')",
			).bind(now - 90 * DAY_MS, now - 10 * DAY_MS),
			env.DB.prepare(
				"INSERT INTO sync_accounts (account_id, generation) VALUES ('plus_with_signin', 'live')",
			),
			env.DB.prepare(
				`INSERT INTO sync_documents
				 (account_id, id, content_hash, language, title, status, announced_at, wpm, wpm_changed_at)
				 VALUES ('plus_with_signin', 'doc', 'hash', 'en', 'Title', 'live', ?1, 285, ?1)`,
			).bind(now),
			env.DB.prepare(
				"INSERT INTO voice_places (id, account_id, expires_at) VALUES ('voice', 'plus_with_signin', ?1)",
			).bind(now + 30_000),
			env.DB.prepare(
				`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of)
				 VALUES ('plus_with_signin', 'plus', 'active', 'polar', ?1, ?1)`,
			).bind(now - 90 * DAY_MS),

			// Active Plus with NO surviving Sign-in (signed out everywhere).
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('plus_no_signin', 'p2@example.com', ?1)",
			).bind(now - 90 * DAY_MS),
			env.DB.prepare(
				`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of)
				 VALUES ('plus_no_signin', 'plus', 'active', 'polar', ?1, ?1)`,
			).bind(now - 90 * DAY_MS),

			// Ended Plus (5 days into 30-day grace) with no surviving Sign-in.
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('plus_ended', 'p3@example.com', ?1)",
			).bind(now - 90 * DAY_MS),
			env.DB.prepare(
				`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of, ended_at)
				 VALUES ('plus_ended', 'plus', 'ended', 'polar', ?1, ?2, ?2)`,
			).bind(now - 90 * DAY_MS, now - 5 * DAY_MS),

			// Free Account created 2 days ago with a Sign-in.
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('free_with_signin', 'f1@example.com', ?1)",
			).bind(now - 2 * DAY_MS),
			env.DB.prepare(
				"INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface) VALUES ('s_f1', 'free_with_signin', ?1, ?2, 'web')",
			).bind(now - 2 * DAY_MS, now - DAY_MS),

			// Free Account created 2 days ago with NO Sign-in (signed out).
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('free_no_signin', 'f2@example.com', ?1)",
			).bind(now - 2 * DAY_MS),

			// Unpaid checkout opened 3 days ago.
			env.DB.prepare(
				"INSERT INTO auth_accounts (id, email, created_at) VALUES ('checkout_open', 'c1@example.com', ?1)",
			).bind(now - 10 * DAY_MS),
			env.DB.prepare(
				"INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES ('checkout_open', 'polar', ?1)",
			).bind(now - 3 * DAY_MS),
		]);

		// 2. Hand the runner the full list. Its ledger must fill the gap without replaying 0015/16.
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
		const applied = await env.DB.prepare(
			"SELECT name FROM d1_migrations ORDER BY id",
		).all<{ name: string }>();
		expect(applied.results.map(({ name }) => name).slice(13, 20)).toEqual([
			"0015_sync_document_text_speed.sql",
			"0016_voice_places.sql",
			"0014_ai.sql",
			"0017_free_accounts.sql",
			"0018_ai_free_budget.sql",
			"0019_trial_retention.sql",
			"0020_ai_permissions.sql",
		]);

		// Every existing Account got a populated last_sign_in_at (from MAX(last_used_at) or migration time).
		const rows = await env.DB.prepare(
			"SELECT id, used_ai, last_sign_in_at, plus_cleared_at FROM auth_accounts ORDER BY id",
		).all<{
			id: string;
			used_ai: number;
			last_sign_in_at: number | null;
			plus_cleared_at: number | null;
		}>();
		const byId = new Map(rows.results.map((r) => [r.id, r]));
		expect(byId.get("plus_with_signin")?.last_sign_in_at).toBe(
			now - 10 * DAY_MS,
		);
		expect(byId.get("free_with_signin")?.last_sign_in_at).toBe(now - DAY_MS);
		for (const id of [
			"plus_no_signin",
			"plus_ended",
			"free_no_signin",
			"checkout_open",
		]) {
			const ts = byId.get(id)?.last_sign_in_at;
			expect(ts, id).not.toBeNull();
			expect(Math.abs((ts ?? 0) - now), id).toBeLessThan(60_000);
		}

		// 3. Simulate the live 2.0 Worker still running against the newly migrated schema.
		expect(
			await env.DB.prepare(
				"SELECT expires_at FROM voice_places WHERE account_id = ?1 ORDER BY expires_at",
			)
				.bind("plus_with_signin")
				.first("expires_at"),
		).toBe(now + 30_000);
		expect(
			await env.DB.prepare(
				"SELECT wpm, wpm_changed_at FROM sync_documents WHERE account_id = ?1 AND id = ?2",
			)
				.bind("plus_with_signin", "doc")
				.first(),
		).toEqual({ wpm: 285, wpm_changed_at: now });
		const liveSignInAt = now + 5_000;
		await env.DB.batch([
			// Live 2.0 verify(): inserts without naming the new columns.
			env.DB.prepare(
				`INSERT INTO auth_accounts (id, email, created_at) VALUES (?1, ?2, ?3)
				 ON CONFLICT (email) DO NOTHING`,
			).bind("live_new", "live@example.com", liveSignInAt),
			env.DB.prepare(
				`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
				 SELECT ?1, id, ?3, ?3, ?4 FROM auth_accounts WHERE email = ?2`,
			).bind("s_live", "live@example.com", liveSignInAt, "web"),
		]);
		// Trigger populated last_sign_in_at even though the live Worker did not know about it.
		expect(
			await env.DB.prepare(
				"SELECT last_sign_in_at FROM auth_accounts WHERE id = 'live_new'",
			).first("last_sign_in_at"),
		).toBe(liveSignInAt);

		// Live 2.0 requireSession(): SELECT + UPDATE last_used_at triggers last_sign_in_at update.
		const liveRenewAt = liveSignInAt + 2 * DAY_MS;
		const liveSession = await env.DB.prepare(
			`SELECT a.id, a.email, s.last_used_at FROM auth_sessions s
			 JOIN auth_accounts a ON a.id = s.account_id WHERE s.id = ?1`,
		)
			.bind("s_live")
			.first<{ id: string; email: string; last_used_at: number }>();
		expect(liveSession?.id).toBe("live_new");
		await env.DB.prepare(
			"UPDATE auth_sessions SET last_used_at = ?2 WHERE id = ?1",
		)
			.bind("s_live", liveRenewAt)
			.run();
		expect(
			await env.DB.prepare(
				"SELECT last_sign_in_at FROM auth_accounts WHERE id = 'live_new'",
			).first("last_sign_in_at"),
		).toBe(liveRenewAt);

		// Live 2.0 sweepAuth() query still runs cleanly against the new schema.
		await env.DB.prepare(
			`DELETE FROM auth_accounts WHERE created_at <= ?1
			 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
			   WHERE b.account_id = auth_accounts.id AND b.first_active_at IS NOT NULL)
			 AND NOT EXISTS (SELECT 1 FROM billing_customers c
			   WHERE c.account_id = auth_accounts.id)`,
		)
			.bind(now - 7 * DAY_MS)
			.run();

		// 4. Deploy the new Worker: sweepAuth and runDailyLifecycle keep every existing Account alive.
		// Also test a defensive case: an Account whose last_sign_in_at is NULL is never deleted by the 12-month clause.
		await env.DB.prepare(
			"INSERT INTO auth_accounts (id, email, created_at, used_ai, last_sign_in_at) VALUES ('null_ts', 'null@example.com', ?1, 1, NULL)",
		)
			.bind(now - 400 * DAY_MS)
			.run();

		await sweepAuth(env, now + 10_000);
		await runDailyLifecycle(
			{
				...env,
				EMAIL: { send: async () => ({ messageId: "m1" }) },
			} as unknown as Env,
			now + 10_000,
		);
		expect(
			(await env.DB.prepare("PRAGMA foreign_key_check").all()).results,
		).toEqual([]);

		const survivors = (
			await env.DB.prepare("SELECT id FROM auth_accounts ORDER BY id").all<{
				id: string;
			}>()
		).results.map((r) => r.id);
		expect(survivors).toEqual([
			"checkout_open",
			"free_no_signin",
			"free_with_signin",
			"live_new",
			"null_ts",
			"plus_ended",
			"plus_no_signin",
			"plus_with_signin",
		]);
	});
});
