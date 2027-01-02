<script lang="ts">
import { nextAfterSignIn } from "#lib/account/client.ts";
import SignInForm from "#lib/account/SignInForm.svelte";
import { m } from "#lib/paraglide/messages.js";
import { goto } from "$app/navigation";
import { page } from "$app/state";

// `?next=` may name only one of Speeedy's own account pages (`nextAfterSignIn`).
const next = nextAfterSignIn(page.url.searchParams.get("next"));
</script>

<svelte:head>
	<title>{m.account_sign_in_name()} - {m.site_name()}</title>
</svelte:head>

<section class="page-column pt-s-4 pb-s-5 space-y-s-4">
	<div class="space-y-s-2">
		<h1 class="headline">{m.account_sign_in_title()}</h1>
		<p class="lead max-w-[44ch]">{m.account_sign_in_lead()}</p>
		<p class="max-w-[44ch] text-ink-2">{m.account_sign_in_how()}</p>
	</div>
	<SignInForm onSignedIn={() => goto(next)} />
</section>
