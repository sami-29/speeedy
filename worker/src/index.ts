/// <reference path="../worker-configuration.d.ts" />
import { handleAccount } from "./account";
import { handleAi } from "./ai";
import { handleAuth, sweepAuth } from "./auth";
import { emailChangeHook, handleBilling, sweepBilling } from "./billing";
import { handleE } from "./e";
import { handleFlags } from "./flags";
import { DAILY_CRON, runDailyLifecycle } from "./lifecycle";
import { handleNewsletter } from "./newsletter";
import { handlePlan } from "./plan";
import { notFound } from "./respond";
import { clearStaleUploads, d1SyncExportSource, handleSync } from "./sync";
import { handleVoice } from "./voice";

type Handler = (
	request: Request,
	env: Env,
	ctx: ExecutionContext,
) => Promise<Response>;

/**
 * The one Speeedy Worker. Each `/api/<name>` belongs to a module. `e`, `flags`, `newsletter`
 * and `plan` exist so far; `auth`, `account`, `voice` and `ai` answer at `/api/<name>/<action>`,
 * and `billing` and `sync` under their names.
 */
const modules = new Map<string, Handler>([
	["e", handleE],
	["flags", handleFlags],
	["newsletter", handleNewsletter],
	["plan", handlePlan],
]);

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const segments = new URL(request.url).pathname.split("/").filter(Boolean);
		// auth has actions under its name; every other module answers at exactly one path.
		if (
			segments[0] === "api" &&
			segments[1] === "auth" &&
			segments.length === 3
		)
			return handleAuth(request, env, ctx, segments[2], emailChangeHook(env));
		if (
			segments[0] === "api" &&
			segments[1] === "account" &&
			segments.length === 3
		)
			return handleAccount(
				request,
				env,
				ctx,
				segments[2],
				d1SyncExportSource(env),
			);
		if (segments[0] === "api" && segments[1] === "sync")
			return handleSync(request, env, ctx, segments.slice(2));
		if (
			segments[0] === "api" &&
			segments[1] === "voice" &&
			segments.length === 3
		)
			return handleVoice(request, env, ctx, segments[2]);
		if (segments[0] === "api" && segments[1] === "ai" && segments.length === 3)
			return handleAi(request, env, ctx, segments[2]);
		if (segments[0] === "api" && segments[1] === "billing")
			return handleBilling(request, env, ctx, segments.slice(2));
		if (segments.length !== 2 || segments[0] !== "api") return notFound();
		const handler = modules.get(segments[1]);
		return handler ? handler(request, env, ctx) : notFound();
	},
	// Minute sweep + daily lifecycle cron (wrangler.jsonc `triggers`).
	async scheduled(controller, env): Promise<void> {
		if (controller.cron === DAILY_CRON) {
			await runDailyLifecycle(env, controller.scheduledTime, {
				clearStaleAnnouncements: clearStaleUploads,
			});
			return;
		}
		// Billing first: it decides which Accounts with a checkout auth may delete. Auth's sweep
		// runs whatever billing's does (it leaves every Account billing holds alone); billing's
		// failure is still thrown after it.
		try {
			await sweepBilling(env, controller.scheduledTime);
		} finally {
			await sweepAuth(env, controller.scheduledTime);
		}
	},
} satisfies ExportedHandler<Env>;
