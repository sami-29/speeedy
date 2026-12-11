<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
</script>

<!-- Prerendered to 404.html, which Cloudflare Pages serves with a 404 for any address that
     matches no file and no `_redirects` rewrite. No canonical link and no og tags: this page is
     never the answer anyone meant to share. -->
<svelte:head>
	<title>{m.not_found_title()}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="page-column pt-s-5 pb-s-5">
	<h1 class="headline enter">{m.not_found_headline()}</h1>
	<p class="lead max-w-[34ch]">{m.not_found_body()}</p>
	<p>
		<a class="button-primary" href={localizeHref("/")}>{m.not_found_home()}</a>
	</p>
</section>
