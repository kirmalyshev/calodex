# AGENTS.md — web

The web application. The third workspace, the only one whose code runs in somebody's browser, and
an application of its own.

Root `AGENTS.md` covers the repo; this covers this directory. `src/backend/AGENTS.md` owns the API this talks
to, and `shared` is the contract both implement.

## What this is

`app.eait.fit` — the browser's front door, and its own process. `server/index.ts` generates the page
with a per-response CSP nonce and serves the bundle beside it; `src/iac/Dockerfile.frontend` is its image
and `frontend` is its compose service in `docker-compose.prod.yml`, publishing nothing. A deployment
that keeps its own deploy tree names its own image and service. Three applications on this box, three deploys:
this one, the API, and the landing page.

**ONE ORIGIN, COMPOSED AT THE EDGE — and that is the property to protect.** Caddy's `@app` block
sends `/`, `/app.js`, `/sw.js` and `/medals/*` here; `/api/v1/*`, `/start` and `/admin` go to the backend on the same
hostname. That is what lets this client call its API with a relative path under `connect-src 'self'`
and no CORS header anywhere. Splitting the two applications did not split the origin, and a change
that makes the browser talk to a second one undoes the whole arrangement.

There is no Caddy on a laptop, so `server/index.ts` forwards what is not its own to the backend when
`EAIT__FRONTEND__BACKEND_ORIGIN` is set — the standard dev-server proxy, and unset in production.

```
bun run demo                                   # the backend, in memory, on :8484
bun run web:build                              # → src/frontend/dist/main.js, served at /app.js
EAIT__FRONTEND__BACKEND_ORIGIN=http://127.0.0.1:8484 bun run web   # this app on :8485, API proxied
bun run check                                  # everything the `check` script in `package.json` runs
bun run web:e2e                                # the browser suite, against the demo model
```

## Two halves, two tsconfigs

`server/` runs under bun. Everything else here runs in a browser. `tsconfig.json` gives the browser
half `types: []` and excludes `server/` and `test/`; `server/tsconfig.json` and `test/tsconfig.json`
are the opposite pair. **A `Bun.file`
that typechecks in client code is a `Bun.file` that ships to a page and is undefined**, which is why
the exclude is written so a new file in this directory is browser code by default.

## Hard rules

- **No framework, and no dependency that is not `@eait/shared` — with ONE exception, PostHog.**
  `analytics.ts` alone imports `posthog-js/dist/module.slim.no-external`: the slim build with no
  script loader, sending to `/ingest` on this origin, which the edge forwards to PostHog's EU host,
  so `connect-src 'self'` is unchanged. Off without `EAIT__FRONTEND__POSTHOG_KEY`; no autocapture,
  no page views, no recordings, nothing persisted. `test/imports.test.ts` names the file and the
  path, and anything else is still refused. This repo already ships a working
  client-side application written this way — `src/backend/api/admin.page.ts` — so the idiom exists
  and costs nothing. Five screens that each re-render a container do not need reconciling. If you
  reach for React, you are adding a build toolchain and two packages to avoid writing
  `replaceChildren`.
- **`@eait/shared` is imported by an allowlist.** `WEB_MODULES` in `test/imports.test.ts` names the
  shared modules the browser may value-import. Each one is pure and dependency-free. Everything else
  is `import type`, which is erased before anything is resolved. A value import of any other module
  pulls that workspace's runtime code into the browser bundle. A module joins `WEB_MODULES` only
  when it is pure. The ONE precedent for `ui/` (#78): dependency-free modules under `src/shared/ui/` — tokens,
  icons, motion, geometry, units — and the surface copy tables may be imported by RELATIVE path, as
  `../shared/mascot.ts`, `stream.ts`, `budget.ts` and `copy.ts` already are. The boundary that makes
  it safe is enforced by a test in `src/shared/ui.test.ts`: a module in `ui/` may import another
  module in `ui/`, `palette.ts`, `design.ts` or `lang.ts`, and nothing else — the day one reaches
  back into the workspace it pulls the runtime in and the test fails.
- **Every request goes through `api.ts`, and every path is RELATIVE.** Never `https://api.eait.fit`,
  and never the backend's own port. The backend has no CORS headers anywhere and must not gain any;
  the moment a cross-origin call is attempted the fix that suggests itself is
  `Access-Control-Allow-Origin`, which is a door this product does not need open. `connect-src
  'self'` in the shell's CSP makes the browser enforce it, and the edge — or the dev proxy — is what
  makes it work.
- **The bearer lives in a closure in `api.ts` and nowhere else.** Not `localStorage`, not
  `sessionStorage`, not on `window`. A token in storage survives the tab and is readable by any
  script that ever runs on this origin — and this origin also carries the admin. The cost of the
  closure is one round trip to `/start/session/token` after a reload, which is the right price.
- **A turn with no answer is kept in IndexedDB (`outbox.ts`), and nothing that authenticates it
  is** (#708). It waits for a session like every other call, and goes on sign-out.
- **`textContent`, never `innerHTML`.** Everything on these screens came from a server response or
  from a person, and the shell's CSP has no `'unsafe-inline'` to fall back on: an injected `<script>`
  would not run, but an injected `<img onerror>` is a defence you are relying on rather than a
  defence you built. Text goes in through `el()` in `shell.ts` or
  `createTextNode`. Markup is parsed in `kit.ts` alone, and `kitEl` escapes NOTHING: the shared kit's builders
  escape their own values, and a screen that writes its own markup puts every value through `esc()`.
- **No inline handler, ever — `addEventListener` only.** The page is served under a nonce policy,
  which refuses `onclick=` attributes outright. One added here is a control that silently stops
  working rather than an error somebody sees.
- **The `src/shared` modules you may reach run on Hermes too.** The phone mounts this workspace's
  `app/*-copy.ts` and its helpers, and Hermes carries `Intl.Collator`, `DateTimeFormat` and
  `NumberFormat` only: `PluralRules`, `ListFormat`, `DisplayNames`, `RelativeTimeFormat` and
  `Segmenter` are `undefined` there, and `new` on one is a process abort a browser never shows.
  `countText` and `listConjunction` (`lang.ts`) own the
  fallbacks (`countryLabel` reads a baked table and needs none) — the full rule is in `src/shared/AGENTS.md`.

## Signing in

There is one way, and it is not in this workspace: `/start` is a server-rendered flow **on the
backend**, reached through the edge on this same origin, that ends by setting an `HttpOnly` session
cookie. This app then POSTs to `/start/session/token` and gets a SECOND bearer token back in the
body — the cookie's own value never enters JavaScript, and the two can be revoked apart. It is a
POST because `SameSite=Lax` withholds the cookie from a cross-site POST, which is what guards it, and
the token is in the body because a bearer in a URL lands in history, in a `Referer` and in every log
between here and the browser.

**That bearer lives twelve hours, and the cookie behind it lives as long as the browser is open**
(`BROWSER_SESSION_TTL_MS`). The phone's six idle months are for a Keychain on the same device for
years; a token minted per page view, on the origin that also serves the admin, would leave a working
credential behind for every tab anybody opened. What makes the short lifetime invisible is `api.ts`:
a 401 re-mints ONCE and replays the call — safe because `resolveUserId` refuses before any handler
runs, so a 401 wrote nothing — and a second 401 is a session that is genuinely over. Never retry
twice: that is an endless pair of requests against a server that has already said no.

## Where to add things

- A new screen → one module `screens/<surface>.ts` returning an element, plus ONE line in
  `main.ts`'s route table (`screen("#/meal/", …)` binds a prefix; `#/` stays the fallthrough). What
  the surfaces share — `el()`, `render()`, the language binding, the profile cache, the
  turn/outbox plumbing — lives in `shell.ts`; a screen that imports a sibling screen's helper is a
  second copy of it. The route's TAB, if it has one, is a line in `shell.ts`'s `TABS`, drawn only
  once the route answers. The screen's own RIGHT SIDE of the top bar (the boards' `wtop`: the date
  row on Home, nothing on Chat) is `frame.bar` — append into it or leave it empty.
- A new server call → a method in `api.ts`. If the endpoint does not exist yet, it goes in
  `src/shared/contract.ts` first, then the backend, then here — the order the root `AGENTS.md` sets.
- A screen's own copy → the surface's `src/shared/app/<surface>-copy.ts` table, in every
  language in `LANGS_READY` (`shell-copy.ts` is the shell's own). A string only this client shows goes in
  `copy.ts` as before.
- Styling → `screens/<surface>.css.ts` for the surface's own rules, `shell.css.ts` for the frame and
  the shared primitives. `server/index.ts` composes its ONE `<style>` block from them plus the
  generated `lightVars`/`fontFaces`/`motionCss`/`iconCss` — a second block is a second thing to keep
  under the policy, and a token retyped into a string is a second copy of it.
- A new path this process answers → a branch in `server/index.ts` AND the `@app` matcher in
  `src/iac/Caddyfile` (and in a private deploy's own edge file, if it has one), in the same commit.
  A path added here alone is a route only a laptop ever reaches.
  `src/scripts/caddyfile-routes.test.ts` checks the public Caddyfile.
