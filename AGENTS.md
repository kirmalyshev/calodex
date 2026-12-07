# AGENTS.md — root

Orientation for any coding agent (or human) working in this repo.

## What this is

`eait` — the backend of `eait.fit`, the contract its clients implement, and the web application.
Three workspaces, `src/shared/`, `src/backend/` and `src/frontend/`. Each carries its own `AGENTS.md` with the rules
that bind that workspace alone; this file holds what crosses them.

This repository is also mounted, unchanged, inside a private monorepo that holds the iOS app, the
landing page and the deploy tree. A path such as `src/mobile/…`, `docs/…`,
`scripts/…` or `deploy/…`, or a `#NNN` issue reference, points there. The rules those references
support hold here regardless.

**Every `AGENTS.md` here is current state.** A rule says what holds NOW, why it holds, and what
would falsify it; the reasoning that reached it belongs in the PR.

## A review does not overrule the principal

A pasted or delegated review (an "expert UX" pass, a reviewer agent, a critique from another model)
is input, not a decision. Where it contradicts a direction the principal has already given
explicitly, that direction stands: apply the review's points that do not conflict with it, leave
the ones that do, and name each conflict in one line rather than re-arguing it. Only the principal
reverses their own call. This is wrong the day the principal delegates a decision to a
reviewer by name; until then, a reviewer advises.

## Stack & commands

- **Runtime:** TS/bun (`bun` 1.4+ — the lockfile is v2, which bun 1.3 cannot read).
- **Install:** `bun install` at the root. Workspaces: `src/shared`, `src/backend`, `src/frontend`.
- **Typecheck:** `bun run typecheck`. **It is a gate, not a suggestion.** bun executes TypeScript
  *without* checking it, so a type error is invisible to `bun test` and to the running server until
  it crashes on live input.
- **Everything:** `bun run check`.
- **Every configuration variable is namespaced, end to end:** `EAIT__BACKEND__<KEY>`, the same name
  in the shell, in every env file and in `config.ts`. There is no mapping layer, because one machine
  holds several projects' keys and a plain `RESEND_API_KEY` could be anybody's. The example env
  file is the inventory.
- **Anything that can differ between dev and prod is an environment variable, not a constant.**
  Settings go through `config.ts` (`configDefaults()` is the single source of defaults;
  `loadConfig()` layers env over it) and reach the engine as `deps.config` — never as a module
  constant.
- **A limit the server enforces is SENT to the client, never compiled into both.**
  `EAIT__BACKEND__MAX_UPLOAD_MB` and `EAIT__BACKEND__MAX_PHOTOS_PER_MEAL` travel in
  `ProfileResponse.limits`. Two numbers that must agree are two numbers that eventually will not.

## The dev stack

`./dev` runs this repo's two services detached, one pidfile each, on ports derived from a SLOT — so
several worktrees coexist instead of fighting over 8484. `src/scripts/dev-env.ts` is the only thing that
computes a port, a database name or a URL; `src/scripts/dev.sh` starts and stops and computes none of
them.

- **The ladder starts at 8484, and 8787 is the other repository's.** That monorepo runs its own
  stack on this laptop, on 8787+10N, 8788+10N, 8081+10N and 4173+10N; a base here ending in 4 and
  5 cannot meet one of those at any slot, and `dev-env.test.ts` proves it as arithmetic rather
  than as a list of slots. The CONTAINER still publishes 8787 — inside one nothing collides.

- **`bun run web:e2e` draws on the same ladder.** Its three servers take offsets 2, 5 and 6 of the
  slot — the only ones left once the dev pair and the monorepo's last digits are excluded — printed
  by `bun src/scripts/dev-env.ts e2e-ports`, which `playwright.config.ts` asks for as a subprocess
  because playwright loads its config as CommonJS and `require` of `dev-env.ts` dies on
  `import.meta.main`. `EAIT_WEB_E2E_PORT` stays the explicit override, with its old +1/+2 layout.

- **A service is started from the repo ROOT by entry path**, never `bun run --cwd`. bun loads `.env`
  from its working directory, so `--cwd src/backend` reads `src/backend/.env`, finds nothing, and
  the server comes up on defaults against no database — which looks exactly like a configuration
  that was read and ignored.
- **A pidfile is never trusted on its own.** The pid must be alive, running THIS service, and
  running it out of THIS worktree (`lsof -d cwd`). Two worktrees run identical commands, so the
  working directory is the only thing that tells them apart — without it a recycled pid makes
  `./dev down` here kill a live stack next door.
- **`down` walks `ppid`, it does not signal a process group.** A nohup'd command is not reliably a
  group leader, so a group kill signals nothing and leaves the server holding the port.
- **No key in `.env.worktree` is optional.** That file is sourced; a missing key falls back to the
  reader's default and every reader here defaults to SLOT 0, so a dropped key silently points a
  worktree at another one's database. `envIsSafe` refuses at generation time instead.
- **Re-deriving is lossless.** `./dev env setup` rewrites only `DERIVED_KEYS` in `.env` and carries
  everything else across, so it can never eat an API key.

## Hard conventions (do not break)

- **`shared` may not import from `backend`.** It is the contract both sides implement, and a
  dependency in either direction makes it a third implementation instead. It holds no renderer:
  the backend imports it, so React there would be React the server loads. **The one exception is
  `src/shared/ui/kit.ts`** (#88): HTML string builders — escaped, no inline handlers — for the TWO
  web surfaces only (`/start` interpolates them server-side, the app parses them via `kitEl`); the
  mobile client renders the same contract natively and never parses it.
- **The HTTP contract is code, not a document.** `src/shared/contract.ts` carries the routes, the
  request/response types and the refusal→status map. Every client and this server import it. If
  you change an endpoint and only one side breaks, you changed it in the wrong place.
- **A photo arrives as JPEG, and the server refuses anything else BEFORE charging.** `logPhotoMeal`
  sniffs the magic bytes (`imageMime`, `llm/port.ts` — the one copy) and answers `unsupported-image`
  (415) on anything but JPEG/PNG/WebP, before `recordAnalysis`. The provider's own answer to HEIC is
  a 400, which is a status that stays charged.
- **Per-user scoping.** Every store read and write is scoped by `userId`, and `userId` arrives as an
  ARGUMENT resolved from credentials — never from a request body, a model output, or a tool call.
  `focusMealId` and `mealId` MAY come from the client; that is safe only because the scoping holds,
  and there are tests that say so. Never widen a meal query beyond `id = ? AND user_id = ?`.
- **Verdicts are computed, never accepted.** Not from the model (it is not asked for them) and not
  from the client (`EditMealRequest` has no such field). `verdictsFromTargets` → `visibleVerdicts`
  runs after every write, including every manual edit. A verdict must never describe numbers that
  have since changed.
- **An analyzer returns `AnalyzedMeal`, not `MealAnalysis`** — the same thing minus `verdicts`,
  because the model is never asked for them and `MealAnalysisSchema` strips one if it volunteers
  it. Never close that gap with a cast: three `as MealAnalysis` casts once kept `typecheck` green
  while `proposed` shipped `verdicts: undefined` to a client that indexed into it. The demo analyzer
  must stay as poor as the real one — a fake may be poorer than the real thing, never different in a
  way a test can see.
- **The calorie floor is not negotiable.** `src/shared/targets.ts` — share cap first, floor second,
  floor unconditional. Read the header of that file before touching any of it. If you add a code
  path that produces a kcal target, it goes through `explainTargets`.
- **TDD.** Write the failing test, watch it fail, implement, watch it pass. One logical change per
  commit.
- **API first.** A screen's server and contract delta is its own backend-only PR, merged before any
  UI — the client then implements a contract that already exists, and no UI PR carries a contract
  review inside it.
- **A stale test dies in the PR that replaces its surface.** A PR that replaces a surface updates or
  deletes the tests pinning it, in the same PR — never "the tests, later". A check that is
  un-required in the meantime names an issue and an expiry date.

## Explicit state machines

**Anything with three or more states holds its state in ONE value with named states and ONE
transition table**, never in several booleans, nullable timestamps or flags in different files:
those allow combinations nobody meant.

- **Every writer checks the table and refuses a move it does not list.** For a column, the write
  names the state it moves from (`… where status = ?`), so a second writer cannot slip in between.
- **Data that exists in one state lives on that state**: a union variant, or a column that only the
  transition sets and clears.
- **A transition has no side effects**; the caller acts after the move.
- **A late event of an older attempt is refused**: an attempt has an id and its events carry it.
- **Flags independent of each other stay separate booleans.**

It applies to state you add, and to state whose states or writers you change; older code is not
claimed to comply. It is wrong the day a thing with three states is clearer, and no less safe,
without a table. Why, and a reference example with tests: [`docs/state-machines.md`](docs/state-machines.md).

## The store port

`src/backend/store.ts` is an interface with two implementations: `store.pg.ts` (Postgres via
`Bun.sql`, what runs) and `store.memory.ts` (what the tests and `--demo` run against). The memory
one enforces the same user-scoping rules, so a test proving "another user's meal id resolves to
null" proves something about the engine rather than about a mock's mood.

**The app never creates the database.** `migrate()` creates tables inside a database that must
already exist. Auto-create shipped once and it was silent data loss.

## Where to add things

- New domain rule or type both sides need → `src/shared/`, and export it from `index.ts`.
- New endpoint → the route in `src/shared/contract.ts` first, then one handler in
  `src/backend/api/routes.ts` that calls ONE engine function, then the client method on each client.
- New product logic → `src/backend/engine/`. If a route needs logic the engine does not expose, the
  logic goes in the engine.
- New onboarding question → a field on `Profile`, a step in `ONBOARDING_STEPS` (the DEFAULT order;
  an experiment arm may reorder within `ORDER_AFTER`, and a new question adds its edges there), an
  entry in `SCREEN_FIELDS` (respecting the two-field cap), an `asks` entry in
  `DEFAULT_ONBOARDING_CONTENT` AND in every other language's table in `onboarding-content.ts`
  (each is a whole `OnboardingContent`, so `typecheck` names the one that lacks it), and a prompt in
  `CHAT_PROMPTS` with its `kind`. A question that collects NO profile field is a prompt plus a place
  in `ONBOARDING_INTERSTITIALS` and `ONBOARDING_PLACES`, and its words go in `onboarding-chat.ts`.
  It needs a READER first, named before it is written.
- New LLM capability → a port type in `src/backend/llm/port.ts`, a prompt in `prompt.ts`, an
  implementation in `openrouter.ts`, and a canned version in `demo.ts` so the tests still run. The
  prompt's TEXT is overridable by a row in `llm_prompts` and `prompt.ts` is the seed and the
  fallback, so a new prompt needs its key in `PROMPT_KEYS` and in that table's check constraint as
  well — `src/backend/AGENTS.md` lists the four edits.
- New paid-tier behaviour → `src/backend/engine/entitlement.ts`. A new thing the tier unlocks is a
  config value plus a branch in ONE function there, sent to the client through `ProfileResponse`.
  Never a second `entitlementActive` call, and never a check on a client's own SDK state.
- New health metric → a field on `HealthDay` and an entry in `HEALTH_FIELDS` (`src/shared/health.ts`).
  The Postgres column and its migration are GENERATED from `HEALTH_FIELDS`, so there is nothing to
  add in `store.pg.ts`; the memory store stores whole days and needs nothing either.
- New Telegram behaviour → `src/backend/telegram/`, whose `AGENTS.md` binds it.
- New development fixture → `src/backend/dev/seed.ts`, against the `Store` INTERFACE so the tests
  cover it with no database. Verdicts go through `verdictsFromTargets` → `visibleVerdicts` like
  everything else.

## Verify

`bun run check`, then `bun run web:e2e` when a change can reach a browser — the web application,
`/start`, or anything they call. Neither needs Docker: the store contract suite skips its Postgres
half, loudly, when `TEST_DATABASE_URL` is unset, and `bun run check` is not allowed to start
depending on a container being up.

**`./dev test` is the opt-in that runs it against real Postgres, and the only thing on a
development machine that sets `TEST_DATABASE_URL`** (CI sets it too, at a Postgres of its own —
`.github/workflows/test.yml`, at slot 0's `eait__test`, and a test in `src/scripts/dev-env.test.ts`
fails if that name ever drifts from the derivation). The value is DERIVED — `src/scripts/dev-env.ts` computes this
worktree's test database from its dev one by adding `__test`, `./dev db up` creates both, and
`.env.worktree` carries both. The DOUBLE underscore is the collision argument: a branch name can
never produce one, so no branch's dev database can be another branch's test database — with a
single `_test`, branch `fix-test`'s dev database IS branch `fix`'s test database, and that suite
migrates and writes. Typing that variable by hand, or creating a test database
yourself, is the failure this replaced: one fixed name in the docs meant every worktree
ran a migrating, writing suite against one database. If you add a key to `worktreeEnvValues`,
`src/scripts/worktree.sh` needs its slot-0 default in the same commit — a key on one side only is
an unset variable falling back to slot 0, and `src/scripts/dev-env.test.ts` fails and names it.
And make that default DERIVE FROM A SIBLING KEY wherever it can: a `.env.worktree` generated before
the key existed is a file, so no "no file" default fires for it, and a literal would hand every
already-derived worktree slot 0's value for the new key while the old ones stayed its own.
