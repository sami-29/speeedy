import { type AccountEnv, accountR2Prefix, purgeR2Prefix } from "./account";
import { pruneAiActions } from "./ai";
import { sweepAuth } from "./auth";
import { eraseEndedProviders } from "./billing";
import { ENDED_PLUS_GRACE_MS, PERIOD_GRACE_MS } from "./billing/entitlement";
import { HAD_PLUS } from "./billing/history";
import { ProviderError } from "./billing/provider";
import { sendMail } from "./mail";
import { clearExpiredVoicePlaces } from "./voice";

export const DAILY_CRON = "0 3 * * *";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Warning email sent this long before the 30-day deletion (and before forced-switch end). */
export const FINAL_WARNING_BEFORE_MS = 7 * DAY_MS;
/** Announced-but-never-uploaded sync documents are cleared after this long. */
export const STALE_ANNOUNCEMENT_MS = DAY_MS;
/** Keep the server copy while a new checkout is open. */
const CHECKOUT_HOLD_MS = 7 * DAY_MS;

const BATCH_LIMIT = 50;

export interface DailyLifecycleHooks {
	/**
	 * Clears announced-but-never-uploaded sync documents older than `cutoffMs`.
	 * Sync (ticket 53) wires its `sync_documents` cleanup here; until then it is a no-op.
	 */
	clearStaleAnnouncements?: (
		env: AccountEnv,
		cutoffMs: number,
	) => Promise<number>;
}

/**
 * Processes ended Plus Accounts (ticket 51):
 * - At 30 days after `ended_at`: erases the provider Customer(s) and Plus data,
 *   keeping the free Account and its Sign-ins.
 * - At 23 days (7 days before deletion): sends the final warning email once.
 * - Before Day 23: sends the "Plus ended — server copy kept 30 days" email once.
 * Resubscribing within 30 days clears `ended_at` in `applyBillingEvent`, keeping the Account
 * and its server copy intact.
 */
export async function processEndedPlus(
	env: AccountEnv,
	now: number,
): Promise<{ notifiedEnded: number; notifiedFinal: number; deleted: number }> {
	// Mark any active row whose period lapsed past PERIOD_GRACE_MS as ended so the 30-day clock starts.
	await env.DB.prepare(
		`UPDATE billing_entitlements
		 SET status = 'ended', ended_at = period_end + ?2
		 WHERE status = 'active'
		   AND period_end IS NOT NULL AND period_end + ?2 <= ?1`,
	)
		.bind(now, PERIOD_GRACE_MS)
		.run();

	const deleteCutoff = now - ENDED_PLUS_GRACE_MS;
	const finalCutoff = now - (ENDED_PLUS_GRACE_MS - FINAL_WARNING_BEFORE_MS);
	const checkoutCutoff = now - CHECKOUT_HOLD_MS;

	// Select only actionable rows so already-notified Accounts in Days 1–22 never starve newer rows.
	const { results } = await env.DB.prepare(
		`SELECT a.id, a.email, b.first_active_at,
		   COALESCE(b.ended_at, b.as_of) AS ended_at,
		   b.ended_notified_at, b.final_notified_at
		 FROM billing_entitlements b
		 JOIN auth_accounts a ON a.id = b.account_id
		 WHERE b.status = 'ended' AND ${HAD_PLUS}
		   AND (
		     COALESCE(b.ended_at, b.as_of) <= ?1
		     OR (b.final_notified_at IS NULL AND COALESCE(b.ended_at, b.as_of) <= ?2)
		     OR (b.ended_notified_at IS NULL AND COALESCE(b.ended_at, b.as_of) > ?2)
		   )
		 ORDER BY COALESCE(b.next_check_at, 0), COALESCE(b.ended_at, b.as_of)
		 LIMIT ?3`,
	)
		.bind(deleteCutoff, finalCutoff, BATCH_LIMIT)
		.all<{
			id: string;
			email: string;
			first_active_at: number | null;
			ended_at: number;
			ended_notified_at: number | null;
			final_notified_at: number | null;
		}>();

	let notifiedEnded = 0;
	let notifiedFinal = 0;
	let deleted = 0;

	const stillDeletable = `EXISTS (
		SELECT 1 FROM billing_entitlements b
		WHERE b.account_id = ?1 AND b.status = 'ended'
		  AND b.ended_at <= ?2
	) AND NOT EXISTS (
		SELECT 1 FROM billing_customers c
		WHERE c.account_id = ?1 AND c.checkout_at > ?3
	)`;

	for (const row of results) {
		const elapsed = now - row.ended_at;
		if (elapsed >= ENDED_PLUS_GRACE_MS) {
			// Move a held or failing Account behind those we haven't tried.
			await env.DB.prepare(
				"UPDATE billing_entitlements SET next_check_at = ?2, ended_at = COALESCE(ended_at, as_of) WHERE account_id = ?1 AND status = 'ended'",
			)
				.bind(row.id, now)
				.run();
			const ready = env.DB.prepare(
				`SELECT 1 FROM auth_accounts WHERE id = ?1 AND ${stillDeletable}`,
			).bind(row.id, deleteCutoff, checkoutCutoff);
			if (!(await ready.first())) continue;
			try {
				if (!(await eraseEndedProviders(env, row.id, now, ready))) continue;
			} catch (error) {
				if (error instanceof ProviderError) continue;
				throw error;
			}
			// A new checkout or renewal during the provider call must stop every
			// write. Keep the entitlement until last so the guard holds throughout
			// this transaction. Queue only the current Sync generation: an R2 retry
			// must never wipe a new copy made after a later subscription.
			const guard = [row.id, deleteCutoff, checkoutCutoff];
			const [queued, cleared] = await env.DB.batch<{ prefix: string }>([
				env.DB.prepare(
					`INSERT OR REPLACE INTO pending_r2_erasures (prefix, created_at)
					 SELECT ?4 || generation || '/', ?5 FROM sync_accounts
					 WHERE account_id = ?1 AND ${stillDeletable} RETURNING prefix`,
				).bind(...guard, accountR2Prefix(row.id), now),
				env.DB.prepare(
					`UPDATE auth_accounts SET extra_voice_hours = 0,
					   plus_cleared_at = CASE WHEN EXISTS (
					     SELECT 1 FROM billing_entitlements WHERE account_id = ?1 AND first_active_at IS NOT NULL
					   ) THEN ?4 ELSE plus_cleared_at END,
					   trial_cleared_at = CASE WHEN EXISTS (
					     SELECT 1 FROM billing_entitlements WHERE account_id = ?1 AND first_active_at IS NULL
					   ) THEN ?4 ELSE trial_cleared_at END
					 WHERE id = ?1 AND ${stillDeletable}`,
				).bind(...guard, now),
				...[
					"sync_documents",
					"sync_tombstones",
					"sync_sessions",
					"sync_settings",
					"sync_daily_goals",
					"sync_training_results",
					"sync_consent",
					"sync_accounts",
					"voice_usage",
					"voice_places",
					"voice_timeouts",
					"billing_alerts",
					"billing_email_syncs",
					"billing_customers",
					"billing_entitlements",
				].map((table) =>
					env.DB.prepare(
						`DELETE FROM ${table} WHERE account_id = ?1 AND ${stillDeletable}`,
					).bind(...guard),
				),
			]);
			if (cleared?.meta.changes) {
				const prefix = queued?.results[0]?.prefix;
				if (prefix) await purgeR2Prefix(env, prefix).catch(() => {});
				deleted += 1;
			}
			continue;
		}

		if (
			elapsed >= ENDED_PLUS_GRACE_MS - FINAL_WARNING_BEFORE_MS &&
			row.final_notified_at === null
		) {
			const sent = await sendMail(env, {
				to: row.email,
				subject: "Your Speeedy server copy will be deleted in 7 days",
				text: [
					"In 7 days we'll delete your synced Library and settings from our servers and remove your billing profile.",
					"",
					'Use "Download my data" at https://speeedy.app/account or start Plus at https://speeedy.app/plus before then to keep your server copy.',
					"",
					"You keep your free Account and stay signed in. Everything saved on your devices stays there.",
				].join("\n"),
			});
			if (sent) {
				await env.DB.prepare(
					`UPDATE billing_entitlements
					 SET final_notified_at = ?2, ended_notified_at = COALESCE(ended_notified_at, ?2)
					 WHERE account_id = ?1 AND status = 'ended'`,
				)
					.bind(row.id, now)
					.run();
				notifiedFinal += 1;
			}
			continue;
		}

		if (
			elapsed < ENDED_PLUS_GRACE_MS - FINAL_WARNING_BEFORE_MS &&
			row.ended_notified_at === null
		) {
			const subject =
				row.first_active_at === null
					? "Your Speeedy Plus trial has ended"
					: "Your Speeedy Plus subscription has ended";
			const sent = await sendMail(env, {
				to: row.email,
				subject,
				text: [
					`${subject}.`,
					"",
					"You keep your free Account and stay signed in. Everything saved on your devices stays there.",
					"",
					"In 30 days we'll delete your synced Library and settings from our servers and remove your billing profile.",
					"",
					'Use "Download my data" at https://speeedy.app/account or start Plus at https://speeedy.app/plus before then to keep your server copy.',
				].join("\n"),
			});
			if (sent) {
				await env.DB.prepare(
					`UPDATE billing_entitlements
					 SET ended_notified_at = ?2, ended_at = COALESCE(ended_at, ?3)
					 WHERE account_id = ?1 AND status = 'ended'`,
				)
					.bind(row.id, now, row.ended_at)
					.run();
				notifiedEnded += 1;
			}
		}
	}

	return { notifiedEnded, notifiedFinal, deleted };
}

/** Finishes any leftover R2 prefixes in `pending_r2_erasures` (ticket 50 / ticket 51). */
export async function finishPendingR2Erasures(
	env: AccountEnv,
): Promise<number> {
	const { results } = await env.DB.prepare(
		"SELECT prefix FROM pending_r2_erasures ORDER BY created_at ASC LIMIT ?1",
	)
		.bind(BATCH_LIMIT)
		.all<{ prefix: string }>();
	let finished = 0;
	for (const { prefix } of results) {
		try {
			await purgeR2Prefix(env, prefix);
			finished += 1;
		} catch {
			// Leave the row for the next daily run.
		}
	}
	return finished;
}

/**
 * Clears announced-but-never-uploaded sync documents older than 24 hours.
 * Delegates to Sync's cleanup hook once ticket 53 creates `sync_documents`.
 */
export async function clearStaleSyncAnnouncements(
	env: AccountEnv,
	now: number,
	clearFn?: DailyLifecycleHooks["clearStaleAnnouncements"],
): Promise<number> {
	if (!clearFn) return 0;
	return clearFn(env, now - STALE_ANNOUNCEMENT_MS);
}

/**
 * Forced-switch emails (ADR 0002, ticket 51): when `BILLING_PROVIDER` differs from an active
 * subscriber's provider, emails them at the switch and again 7 days before their paid period
 * ends so they can re-subscribe on the new provider without losing their server copy.
 */
export async function sendForcedSwitchEmails(
	env: AccountEnv,
	now: number,
): Promise<{ notifiedSwitch: number; notifiedFinal: number }> {
	const activeProvider = env.BILLING_PROVIDER;
	if (!activeProvider) return { notifiedSwitch: 0, notifiedFinal: 0 };

	const { results } = await env.DB.prepare(
		`SELECT a.id, a.email, b.period_end, b.switch_notified_at, b.switch_final_notified_at
		 FROM billing_entitlements b
		 JOIN auth_accounts a ON a.id = b.account_id
		 WHERE b.status = 'active' AND b.provider != ?1
		   AND (b.switch_notified_at IS NULL
		        OR (b.switch_final_notified_at IS NULL
		            AND b.period_end IS NOT NULL
		            AND b.period_end - ?2 <= ?3))
		 ORDER BY COALESCE(b.period_end, 0) ASC
		 LIMIT ?4`,
	)
		.bind(activeProvider, FINAL_WARNING_BEFORE_MS, now, BATCH_LIMIT)
		.all<{
			id: string;
			email: string;
			period_end: number | null;
			switch_notified_at: number | null;
			switch_final_notified_at: number | null;
		}>();

	let notifiedSwitch = 0;
	let notifiedFinal = 0;

	for (const row of results) {
		if (row.switch_notified_at === null) {
			const endNote = row.period_end
				? `Your Plus access continues until ${new Date(row.period_end).toISOString().slice(0, 10)}.`
				: "Your Plus access continues to the end of your current period.";
			const sent = await sendMail(env, {
				to: row.email,
				subject: "Speeedy Plus has moved to a new payment provider",
				text: [
					"Speeedy Plus has switched payment providers, so your current subscription will not auto-renew.",
					"",
					endNote,
					"",
					"When your current period ends, you can start a new Plus subscription at https://speeedy.app/plus. Your Account and server copy stay intact.",
				].join("\n"),
			});
			if (sent) {
				await env.DB.prepare(
					`UPDATE billing_entitlements SET switch_notified_at = ?2
					 WHERE account_id = ?1 AND status = 'active' AND provider != ?3`,
				)
					.bind(row.id, now, activeProvider)
					.run();
				notifiedSwitch += 1;
			}
			continue;
		}

		if (
			row.switch_final_notified_at === null &&
			row.period_end !== null &&
			row.period_end - FINAL_WARNING_BEFORE_MS <= now
		) {
			const sent = await sendMail(env, {
				to: row.email,
				subject: "7 days left on your current Speeedy Plus period",
				text: [
					`Your Speeedy Plus period ends on ${new Date(row.period_end).toISOString().slice(0, 10)} and will not auto-renew after our payment-provider switch.`,
					"",
					"Visit https://speeedy.app/plus to start a subscription and keep Sync and Server Voices running without interruption.",
				].join("\n"),
			});
			if (sent) {
				await env.DB.prepare(
					`UPDATE billing_entitlements SET switch_final_notified_at = ?2
					 WHERE account_id = ?1 AND status = 'active' AND provider != ?3`,
				)
					.bind(row.id, now, activeProvider)
					.run();
				notifiedFinal += 1;
			}
		}
	}

	return { notifiedSwitch, notifiedFinal };
}

/**
 * The one daily Cron job (ticket 51): runs each module's daily retention and lifecycle job.
 * Each job is isolated so one failure never skips the rest; any failure is rethrown at the end.
 */
export async function runDailyLifecycle(
	env: AccountEnv,
	now: number,
	hooks: DailyLifecycleHooks = {},
): Promise<void> {
	const jobs: (() => Promise<unknown>)[] = [
		() => sweepAuth(env, now),
		() => processEndedPlus(env, now),
		() => finishPendingR2Erasures(env),
		() => clearStaleSyncAnnouncements(env, now, hooks.clearStaleAnnouncements),
		() => sendForcedSwitchEmails(env, now),
		() => pruneAiActions(env, now),
		() => clearExpiredVoicePlaces(env, now),
	];
	let firstError: unknown;
	for (const run of jobs) {
		try {
			await run();
		} catch (error) {
			if (firstError === undefined) firstError = error;
		}
	}
	if (firstError !== undefined) throw firstError;
}
