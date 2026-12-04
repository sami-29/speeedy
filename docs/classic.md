# Speeedy Classic at /classic/

Speeedy Classic is the 1.x app, frozen, served at `/classic/` on the same origin as 2.0. A reader who prefers it keeps it, and a returning reader's 1.x Library is still there, because the two apps share one origin and one IndexedDB. This note records what was checked before building it and how it is put together.

## What changed from 1.x

Everything lives in the `classic` workspace package, copied from the 1.x release (`origin/main` at `028caa2`, version 1.3.0). Four things differ from that release:

- **Base path.** `classic/vite.config.ts` sets `base: "/classic/"`. The manifest's `id`, `start_url`, `scope` and icon paths move under it too.
- **Noindex.** `index.html` carries `<meta name="robots" content="noindex">`, and `app/static/_headers` sends `X-Robots-Tag: noindex` for `/classic` and `/classic/*`. The canonical link to 2.0's front door is gone, and so are 1.x's `robots.txt`, `sitemap.xml` and Search Console file: the site's own are the only ones.
- **Banner.** `classic/src/banner/classic-banner.ts` has plain text links to 2.0 and "Tell us what's missing". The Classic reader opens without the strip.
- **Counting.** `classic/src/main.ts` counts one page view per load (below).

Nothing else of 1.x was edited. Its own tests (`classic/src/**/*.test.ts`) still run in `pnpm test:unit`.

## The checks

### 1. Storage keys do not clash

2.0 and Classic share the origin's localStorage, sessionStorage, IndexedDB and Cache Storage. What each keeps:

| Where | Classic (1.x) | 2.0 |
| --- | --- | --- |
| localStorage | `speeedy:welcome-dismissed`, `speeedy:recent-minimized`, `speeedy:last-doc-id` | `speeedy.theme`, `speeedy.appearance`, `speeedy.reader`, `speeedy.surveys`, and the other `speeedy.*` keys, `speeedy.flags.*` |
| sessionStorage | `speeedy:profile-tab`, `speeedy:pomodoro-state` | none of the same names |
| IndexedDB | `speeedy-db` (`profile`, `documents`) | `speeedy-library` and the voice's audio database |
| Cache Storage | Workbox's `workbox-precache-v2-…` for `/classic/` | `speeedy-precache-<version>`, `speeedy-kokoro-v1`, `speeedy-reading-fonts-v1` |

1.x writes `speeedy:` with a colon and 2.0 writes `speeedy.` with a dot, so no name is shared. The one name both apps know is `speeedy-db` and `speeedy:last-doc-id`, which 2.0 only reads (`app/src/lib/legacy-import/read.ts`) to bring the Library over. Neither app clears the other's caches: 2.0's worker deletes only caches that start with `speeedy-precache-`, and Workbox cleans only its own `workbox-precache` ones.

`app/test/classic.test.ts` scans both sources and fails if a name ever appears on both sides.

### 2. 1.x's service worker is scoped to /classic/

1.x registers its worker with `vite-plugin-pwa`, which derives the worker's URL and scope from the base path. The built `registerSW.js` calls `navigator.serviceWorker.register('/classic/sw.js', { scope: '/classic/' })`, and the precache entries in `sw.js` are relative to it. Registrations are keyed by scope, so 2.0's worker (scope `/`) and Classic's (scope `/classic/`) sit side by side, and a navigation inside `/classic/` goes to the narrower one. `app/e2e/classic.spec.ts` checks the registration in a browser.

2.0's worker does not precache any file of Classic: it lists every path it caches by name (`app/src/lib/pwa/precache.ts`), and none starts with `/classic`.

## How it is served

`app/scripts/include-classic.ts` runs first in the app's `build`. It builds the `classic` package when its build is missing or older than its sources, then copies `classic/dist` to `app/static/classic` (not committed). SvelteKit serves that folder in dev, in preview and in the production build, so the e2e run tests the same files Cloudflare Pages will. `pnpm build` at the root builds Classic first because the app depends on the package.

The links to Classic (the 2.0 notice, the reader's settings panel) carry `data-sveltekit-reload`, so they are full page loads, never client routes.

## Retirement notice and carry-over

Set `SPEEEDY_CLASSIC_RETIREMENT_DATE` in the build environment to a date in `YYYY-MM-DD` format. The notice appears for the 30 calendar days before that date, using the reader's local calendar. With the flag unset nothing shows, and a value that is not a real date fails the app's build. Changing or clearing the flag rebuilds Classic's HTML and updates its precache.

The retirement deploy can await `rerunLegacyImport()` from `app/src/lib/legacy-import/start.ts` in the browser. It reads `speeedy-db` again and adds missing documents to the 2.0 Library by `contentHash`. The 1.x database is read-only during carry-over.

## Analytics

- **Page views.** `/classic` is a route in the event registry (`packages/contracts/src/events.ts`, `ROUTES`), so the Worker's `/api/e` accepts a `$pageview` for it. Classic sends one per page load, with the route and nothing else: its hash routes are not counted, so the number reads as visits, which is what retiring Classic needs.
- **Tell us what's missing.** The banner opens a form that sends the 2.0 feedback event (`feedback_sent`, the same PostHog survey) with topic `idea`, area `other`, route `/classic` and app version `classic`, through `/api/e` with the honeypot field. Filter by route to see Classic's answers apart from 2.0's.
- **Source maps.** PostHog's `sourcemap inject` step skips `**/classic/**`, so the frozen bundles are not rewritten.

## Open points for the owner

- 1.x still loads its Umami script and sends its own feedback form to Formspree, as it always did. 2.0's privacy page does not mention either. This note does not change Classic's behaviour, so the page may need a line, or Classic a change, before 2.0 launches.
- Cloudflare Pages should serve `/classic/` from `classic/index.html` and redirect `/classic` to it. This has not been run against a Pages deploy; check it on the first preview.
- A reader who used 1.x at the old root may still have 1.x's old worker registered at scope `/`. 2.0's worker registers at the same scope with a different script, which should replace it on the reader's first visit to 2.0. This is not tested: check it on a device that has used 1.x.
