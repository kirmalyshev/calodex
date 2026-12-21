// Composition root. The only file allowed to know which store and which model provider are in use.
//
// `--demo` swaps the Postgres store for the in-memory one and the real provider for a canned
// analyzer, so the whole product can be driven end to end — onboarding, chat, photo, edit — with no
// database and no API key. That is not a toy: it is how the app is developed on a plane, and how a
// UI change gets reviewed without spending money on vision calls.

import { leaveRotation } from "./shutdown.ts";
import {
  configDefaults, demoConfig, loadConfig, redact, type Config,
} from "./config.ts";
import {
  armDemoFault, clearDemoFaults, demoFaultResponse, demoFaults, parseDemoFault, takeDemoFault,
} from "./faults.ts";
import { AuthError, remoteVerifier, type Verifier } from "./auth/verify.ts";
import { createRouter } from "./api/routes.ts";
import type { WebProvider, WebSignInProvider } from "./auth/web-oauth.ts";
import { demoPorts } from "./llm/demo.ts";
import { grantEveryAccount } from "./dev/grant.ts";
import { isAgentProvider, localAgentPorts, probeAgentCli } from "./llm/local-agent.ts";
import { choosePush } from "./push/choose.ts";
import { chooseMail } from "./mail/choose.ts";
import { appleAdServices } from "./adservices.ts";
import { posthogAnalytics } from "./analytics/posthog.ts";
import { openRouterPorts } from "./llm/openrouter.ts";
import { loadPrompts } from "./llm/prompt.ts";
import { saveSwitch, collectPushReceipts, drainJobs, mealSlotTick, preloadMealCardAtBoot, pushTick, reaskPendingAttributions, runCampaigns, startJobs, pruneAgedHealthDays, type EngineDeps } from "./engine/index.ts";
import { refreshCatalog } from "./engine/catalog-refresh.ts";
import { TURN_OUTCOME_TTL_MS } from "./engine/turns.ts";
import { HEALTH_RETENTION_DAYS, localDate } from "@eait/shared";
import { memoryStore } from "./store.memory.ts";
import { postgresStore } from "./store.pg.ts";
import { SWITCH_KEYS, type Store, type SwitchKey } from "./store.ts";
import { createBot, superviseBot } from "./telegram/bot.ts";
import { leaderBot } from "./telegram/leader-bot.ts";
import { installBrandSource, withRequestBrand } from "./brand.ts";

const demo = process.argv.includes("--demo");
/**
 * WHICH ANSWERS THIS SERVER SERVES, independently of which store it holds.
 *
 * `--demo` alone is the canned analyzer and the canned coach; `--demo --llm real` is the same
 * in-memory server answering with the real models, which is the one shape a browser suite needs to
 * exercise the model's own behaviour without a database or a provider console. `--llm demo` does
 * the inverse on a real server. One entry point, two kinds of answer, named rather than implied.
 */
const llmArg = ((): "demo" | "real" => {
  const i = process.argv.indexOf("--llm");
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (v === "demo" || v === "real") return v;
  return demo ? "demo" : "real";
})();
const cannedLlm = llmArg === "demo";

/**
 * WHICH CREDENTIAL THIS SERVER TRUSTS, independently of which store it holds.
 *
 * `--demo` already implies it; `--auth demo` wires the canned verifier
 * (`demo:<provider>:<subject>`) onto a REAL store — the one shape a suite needs when the backend
 * must restart mid-flow and the account has to survive it (ieat-app's `e2e-outbox.sh`). The same
 * loopback rule as every demo shape, enforced below after `loadConfig`: a canned credential on a
 * real store is an account factory for anybody who can reach the port, so a routable address is
 * refused rather than bound.
 */
const authArg = ((): "demo" | "real" => {
  const i = process.argv.indexOf("--auth");
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (v === "demo" || v === "real") return v;
  return demo ? "demo" : "real";
})();
const cannedAuth = authArg === "demo";

const config: Config = demo ? demoConfig() : loadConfig();

// A real server carries the card renderer in its image, so a missing font or harfbuzz asset is a
// boot failure — here, before migrations, leadership or the listener, so a broken image in a restart
// loop repeats none of them. The demo binary skips it: Xcode Cloud runs that backend without the
// generated font tree, and the a11y walk never asks for a card.
await preloadMealCardAtBoot(demo);

/**
 * `--grant N`: every account this process CREATES is granted N analyses through the admin's own
 * path (`dev/grant.ts`). There is no default sample (ieat-app#2364), so a demo grants a huge one
 * unless told otherwise (`--grant 1` for the paywall runner); a real store grants only on request,
 * and only on loopback — the production command passes no flag.
 */
const grantArg = process.argv.indexOf("--grant");
const grant = grantArg >= 0 ? Number(process.argv[grantArg + 1]) : demo ? 1_000_000 : null;
if (grant !== null && !(Number.isInteger(grant) && grant >= 0)) {
  console.error(`[eait] --grant takes a whole number of analyses, got "${process.argv[grantArg + 1]}"`);
  process.exit(1);
}

/**
 * `--switch <key>` (repeatable, calodex_app#4126): turns the named admin switch ON at boot, through
 * `saveSwitch` — the engine's own path, never a parallel store write. It is how a demo backend
 * reaches a flag (`voice.input` for the a11y walk and the voice flows) without a staff bearer. The
 * same rule as `--grant`: a key the store does not know refuses to boot, and on a real store it
 * binds loopback only. On a real store the write lands in THAT database as an admin_switches row
 * and persists across boots (set_by is the nil uuid); every e2e and a11y backend uses its own
 * worktree database, never a shared or prod one.
 */
const bootSwitches: SwitchKey[] = [];
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] !== "--switch") continue;
  const key = process.argv[i + 1] ?? "";
  if (!(SWITCH_KEYS as readonly string[]).includes(key)) {
    console.error(`[eait] --switch: unknown switch "${key}" — the store's keys are ${SWITCH_KEYS.join(", ")}`);
    process.exit(1);
  }
  bootSwitches.push(key as SwitchKey);
}

if ((cannedAuth || grant !== null || bootSwitches.length > 0) && !demo && !["127.0.0.1", "::1", "localhost"].includes(config.host)) {
  console.error(`[eait] --auth demo, --grant and --switch on a real store bind loopback only — got EAIT__BACKEND__HOST=${config.host}`);
  process.exit(1);
}

// `--demo --llm real` is the one combination the demo config cannot answer on its own: it names no
// key, because a demo server never needed one. Taken from the environment here, and refused rather
// than half-configured — a server that says it is answering with the real model and is not is worse
// than one that will not start.
if (demo && llmArg === "real") {
  const provider = process.env.EAIT__BACKEND__LLM_PROVIDER ?? "openrouter";
  if (provider !== "openrouter" && provider !== "openai-compatible" && !isAgentProvider(provider)) {
    console.error(`[eait] --llm real does not know provider "${provider}"`);
    process.exit(1);
  }
  if (provider === "openrouter") {
    const key = process.env.EAIT__BACKEND__LLM_API_KEY ?? "";
    if (key === "") {
      console.error("[eait] --llm real needs EAIT__BACKEND__LLM_API_KEY; run without it for the canned answers");
      process.exit(1);
    }
    config.llmApiKey = key;
  }
  if (provider === "openai-compatible") {
    const url = process.env.EAIT__BACKEND__LLM_BASE_URL ?? "";
    if (url === "") {
      console.error("[eait] --llm real with openai-compatible needs EAIT__BACKEND__LLM_BASE_URL");
      process.exit(1);
    }
    config.llmBaseUrl = url;
    config.llmApiKey = process.env.EAIT__BACKEND__LLM_API_KEY ?? "";
    // The compiled-in model ids are OpenRouter's; a self-hosted server names its own.
    for (const name of ["EAIT__BACKEND__LLM_MODEL", "EAIT__BACKEND__LLM_CHAT_MODEL"]) {
      if (!process.env[name]) {
        console.error(`[eait] --llm real with openai-compatible needs ${name}`);
        process.exit(1);
      }
    }
  }
  const d = configDefaults();
  config.llmProvider = provider;
  config.llmModel = process.env.EAIT__BACKEND__LLM_MODEL ?? d.llmModel;
  config.llmChatModel = process.env.EAIT__BACKEND__LLM_CHAT_MODEL ?? d.llmChatModel;
}

// The session lifetime reaches the store the same way every other setting reaches the engine: as an
// argument from the composition root, never as a module constant either side could disagree about.
const storeOptions = {
  sessionTtlMs: config.sessionTtlDays * 24 * 60 * 60 * 1000,
  maxConnections: config.databaseMaxConnections,
};
const backing: Store = demo
  ? memoryStore(storeOptions)
  : await postgresStore(config.databaseUrl, storeOptions);
const store: Store = grant !== null ? grantEveryAccount(backing, grant) : backing;

if (demo) await (await import("./dev/demo-catalog.ts")).loadDemoCatalog(store);

// THE ADMIN IS GRANTED HERE OR NOWHERE (#391a).
//
// Out of band, at boot, from a UUID in configuration — never from a request, and never by a
// self-service path. Idempotent on purpose: the off-site backup is restored on every deploy, so a
// grant applied once by hand would vanish under a pre-role dump and leave an instance nobody can
// administer.
//
// A LOUD FAILURE WHEN THE ID NAMES NOTHING. `setRole` creates no account, so a typo would
// otherwise be silence — and an admin nobody can sign in as reads exactly like a working one.
if (config.adminBootstrapUserId !== "") {
  const granted = await store.setRole(config.adminBootstrapUserId, "admin");
  console.log(granted
    ? `[eait] admin role held by ${config.adminBootstrapUserId}`
    : `[eait] ADMIN BOOTSTRAP FAILED: no account ${config.adminBootstrapUserId}. `
      + "Nobody has been made an admin. Sign in once to create the account, then use its user id.");
}

const push = choosePush(config, demo);

// Same rule push has: `log` needs nothing and is the default; `resend` reached `loadConfig`
// already, so a missing key never gets this far — the process refused to boot first.
const mail = chooseMail(config);

// A `*-cli` provider answers through a binary ON THIS HOST — `claude -p`, `codex exec` — paid for
// by the operator's own agent subscription and authenticated here, which is why it exists for
// development and self-hosting and is never the prod default. The probe IS the "never prod by
// accident" guard: the prod image carries no binary, so a `*-cli` provider set there cannot come
// up — running one means the CLI and its auth were installed on purpose.
if (!cannedLlm && isAgentProvider(config.llmProvider)) {
  try {
    const version = await probeAgentCli(config.llmProvider);
    console.log(`[eait] llm provider: ${config.llmProvider} (${version}) — a local agent CLI, development and self-hosted only`);
  } catch (e) {
    console.error(`[eait] EAIT__BACKEND__LLM_PROVIDER=${config.llmProvider}: ${(e as Error)?.message ?? e}`);
    process.exit(1);
  }
}

const deps: EngineDeps = {
  store,
  config,
  push,
  mail,
  // A --demo server never reaches Apple: attributeInstall answers unavailable there.
  ...(demo ? {} : { adServices: appleAdServices() }),
  // Server analytics: off unless the key and the host are both set, and never from a --demo server.
  ...(() => { const analytics = demo ? undefined : posthogAnalytics(config); return analytics ? { analytics } : {}; })(),
  llm: cannedLlm
    ? demoPorts()
    : isAgentProvider(config.llmProvider)
      ? localAgentPorts({
          provider: config.llmProvider,
          timeoutMs: config.llmTimeoutMs,
          concurrency: config.llmAgentConcurrency,
          // The CLI's OWN model spelling, passed only when set: the compiled-in defaults are
          // OpenRouter ids, which name a model the CLI does not have.
          model: process.env.EAIT__BACKEND__LLM_MODEL ? config.llmModel : undefined,
          chatModel: process.env.EAIT__BACKEND__LLM_CHAT_MODEL ? config.llmChatModel : undefined,
          prompts: () => loadPrompts(store),
        })
      : openRouterPorts({
          apiKey: config.llmApiKey,
          model: config.llmModel,
          chatModel: config.llmChatModel,
          reasoningEffort: config.llmReasoningEffort,
          // Comma-separated provider names; empty disables the pin and lets OpenRouter route.
          providerOrder: config.llmProviderOrder.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
          providerSort: config.llmProviderSort,
          fallbackModels: config.llmFallbackModels.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
          baseUrl: config.llmBaseUrl,
          dialect: config.llmProvider === "openai-compatible" ? "openai" : "openrouter",
          pricePerMTok: config.llmPricePerMTok,
          timeoutMs: config.llmTimeoutMs,
          maxTokens: config.llmMaxTokens,
          routeMaxTokens: config.llmRouteMaxTokens,
          routeStallMs: config.llmRouteStallMs,
          // The one place the transport is joined to the store. It is a function rather than a value
          // because an edit must be live without a restart, and it is `loadPrompts` rather than a
          // bare `store.getPrompts` because that function is the one that cannot throw: an empty
          // table, a deleted row, a row that fails containment and a database that is down all come
          // back as the prompts compiled into `llm/prompt.ts`.
          prompts: () => loadPrompts(store),
        }),
};

// ── Health retention ─────────────────────────────────────────────────────────────────────────
//
// `HEALTH_RETENTION_DAYS` says how old a health row may be AND STILL BE STORED. Only the ingest
// bound enforced that, so a day accepted inside the window stayed there forever once it left it:
// an account open for six years held six years of special-category data, five of them servable and
// the sixth reachable by nothing but a database dump (#562).
//
// ON LEADERSHIP AND ONCE A DAY WHILE HELD — the leader's pass is this process's startup sweep,
// and a takeover runs one immediately, so a restarted leader's successor still gets it. A plain
// interval rather than a timer to a wall-clock hour: the 20:30 line re-arms because an hour's
// DST drift is visible to the people receiving it, and the only thing that can see this one
// drift is a row that leaves a day later than it might have.
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// How long an account nobody can reach again is kept (#106) — and since #3357, only when it is a
// pure shell: an account carrying any onboarding event keeps its answers forever, so what the
// sweep still removes is the credential that never produced a funnel row. A setting
// (`EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS`) rather than a constant, because a window that can
// differ between dev and prod is config — zero disables the sweep outright. An identity that can
// sign back in, one logged meal, or a session used inside the window each keep the account too;
// the store owns the precise test.
const sweepHealthRetention = async () => {
  // Idle sessions and expired proposals ride the same pass now: they were a one-off sweep at
  // startup until the leader gate (#414) — under two replicas that would be two passes and two
  // log lines, and an idempotent delete costs nothing to run daily.
  const pruned = await store.pruneExpiredTokens().catch((e: unknown) => {
    console.error(`[eait] token sweep failed: ${(e as Error)?.message ?? e}`);
    return 0;
  });
  if (pruned > 0) console.log(`[eait] pruned ${pruned} idle session token(s)`);
  const unused = await store.pruneMcp().catch((e: unknown) => {
    console.error(`[eait] mcp sweep failed: ${(e as Error)?.message ?? e}`);
    return 0;
  });
  if (unused > 0) console.log(`[eait] pruned ${unused} unused assistant connection(s)`);
  const stale = await store.pruneExpiredPendings().catch((e: unknown) => {
    console.error(`[eait] proposal sweep failed: ${(e as Error)?.message ?? e}`);
    return 0;
  });
  if (stale > 0) console.log(`[eait] pruned ${stale} expired proposal(s)`);
  try {
    const gone = await pruneAgedHealthDays(deps);
    if (gone > 0) console.log(`[eait] pruned ${gone} health row(s) past ${HEALTH_RETENTION_DAYS} days`);
  } catch (e) {
    // One failed sweep must not take the interval with it, for the reason the evening line says.
    console.error(`[eait] health retention sweep failed: ${(e as Error)?.message ?? e}`);
  }
  // A turn's answer is kept for a replay of it and no longer (#708); the claim stays. Its own try, so
  // a failed health sweep does not keep answers past their time.
  await store.forgetTurnOutcomes(Date.now() - TURN_OUTCOME_TTL_MS).catch((e: unknown) => {
    console.error(`[eait] turn answer sweep failed: ${(e as Error)?.message ?? e}`);
  });
  await store.forgetJobs(Date.now() - TURN_OUTCOME_TTL_MS).catch((e: unknown) => {
    console.error(`[eait] job sweep failed: ${(e as Error)?.message ?? e}`);
  });
  // Counts only: the ids are nobody's business once the rows are gone.
  if (config.abandonedAccountIdleDays > 0) {
    await store.pruneAbandonedAccounts(Date.now() - config.abandonedAccountIdleDays * DAY_MS)
      .then((gone) => {
        if (gone > 0) console.log(`[eait] pruned ${gone} account(s) idle past ${config.abandonedAccountIdleDays} days`);
      })
      .catch((e: unknown) => {
        console.error(`[eait] abandoned account sweep failed: ${(e as Error)?.message ?? e}`);
      });
  }
};

// ── AdServices attribution re-ask ────────────────────────────────────────────────────────────
//
// Apple's token answers for 24 h, often only after the person has closed the app's own 5/15/45 s
// retry window (#4627). The minute pass belongs to the leader for the same reason the sweeps do;
// the row claim is the real fence, so a takeover mid-attempt cannot write over the newer attempt.
let reaskingAttribution = false;
const reaskAttributionTokens = async () => {
  if (reaskingAttribution) return;
  reaskingAttribution = true;
  try {
    const r = await reaskPendingAttributions(deps);
    if (r.claimed > 0) {
      console.log(`[eait] AdServices re-ask: ${r.claimed} claimed, ${r.resolved} resolved, ${r.invalid} invalid, ${r.expired} expired, ${r.retried} rescheduled`);
    }
  } catch (e) {
    console.error(`[eait] AdServices re-ask failed: ${(e as Error)?.message ?? e}`);
  } finally {
    reaskingAttribution = false;
  }
};

// The copies kept to undo an assistant's change last a day (#1180), and "a day" is what the person was
// told: an hourly pass, because the daily one could keep a deleted meal for two.
const sweepMealUndo = async () => {
  const gone = await store.pruneMealUndo().catch((e: unknown) => {
    console.error(`[eait] undo sweep failed: ${(e as Error)?.message ?? e}`);
    return 0;
  });
  if (gone > 0) console.log(`[eait] pruned ${gone} undo copies`);
};

// ── Catalog refresh ──────────────────────────────────────────────────────────────────────────
//
// `food_ref` follows fooddb's single current snapshot (ieat-app#1778, eait#649), keyed on its
// `built_at` — a rebuild of the same day is new data. A no-op without
// EAIT__BACKEND__FOODDB_READ_KEY, which is also how it stays off under --demo. The leader runs it
// at takeover and hourly while held: each pass is a cheap `built_at` list call, and the ~45 MB
// export downloads only on a new build. `refreshCatalog` never throws and
// never puts the key in a message; the guard only stops a slow load overlapping the next trigger.
let catalogBuiltAt: string | undefined;
let catalogBusy = false;
const refreshFoodCatalog = async () => {
  if (catalogBusy || config.fooddbReadKey === "") return;
  catalogBusy = true;
  try {
    const r = await refreshCatalog({ store }, { key: config.fooddbReadKey, base: config.fooddbUrl, lastBuiltAt: catalogBuiltAt });
    if (r.kind === "loaded") {
      catalogBuiltAt = r.built_at;
      // `putFoodRefs` already upserted the index; the rebuild is the clean catch-all. Its own
      // try/catch: every caller `void`s this function, so a throw here is an unhandled rejection.
      try {
        const idx = await store.refreshFoodIndex();
        console.log(`[eait] food catalog: snapshot ${r.day} built ${r.built_at} loaded, ${r.written} of ${r.read} lines written; matcher index ${idx.rows} rows in ${idx.ms}ms`);
      } catch (e) {
        console.error(`[eait] food index rebuild after snapshot ${r.day} failed: ${(e as Error)?.message ?? e}`);
      }
    } else if (r.kind === "unchanged") {
      catalogBuiltAt = r.built_at;
    } else if (r.kind === "failed") {
      console.error(`[eait] food catalog refresh failed: ${r.message}`);
    }
  } finally {
    catalogBusy = false;
  }
};

// ── Leadership: the work exactly one replica may do ──────────────────────────────────────────
//
// The evening line, the daily sweep and the Telegram poll each exist once per CLUSTER, not once
// per process — a second backend running all three would send the line twice and poll Telegram
// twice (which Telegram answers 409). Leadership is the store's session advisory lock
// (`tryLeadership`): it dies with the connection holding it, so a crashed leader's successor is
// whichever replica asks next — every one asks every ELECTION_MS — and a deliberate release at
// shutdown hands it over without waiting the dead session out. A handover costs the singletons
// one interval of silence: Telegram holds the unacked updates meanwhile, and the sweep's work is
// idempotent by construction.
const ELECTION_MS = 15_000;
let leader = false;
/** Set the moment a shutdown starts: `/health` goes 503 and the election stops re-contesting. */
let draining = false;
const telegramConfigured = !demo && config.telegramBotToken !== "";
const telegram = leaderBot(() => superviseBot(createBot(deps, config.telegramBotToken), {
  up(username) {
      if (config.telegramBotUsername !== username) console.log(`[eait] telegram connector on as @${username}`);
      config.telegramBotUsername = username;
    },
  down() { config.telegramBotUsername = ""; },
}));
const elect = async (): Promise<void> => {
  if (draining) return;
  let held: boolean;
  try {
    held = await store.tryLeadership();
  } catch (e) {
    // One failed check keeps the current answer for an interval rather than tearing the
    // singletons down and putting them back on a blip.
    console.error(`[eait] leadership check failed: ${(e as Error)?.message ?? e}`);
    return;
  }
  // The check was in flight when the shutdown began: answering to it now would start the
  // singletons inside a draining process.
  if (draining) return;
  if (held === leader) return;
  leader = held;
  if (held) {
    console.log("[eait] this replica is the leader");
    if (telegramConfigured) telegram.on();
    void sweepHealthRetention();
    void reaskAttributionTokens();
    void sweepMealUndo();
    void refreshFoodCatalog();
    return;
  }
  console.log("[eait] leadership lost; the singletons stop here");
  await telegram.off();
};
await elect();
setInterval(() => { void elect(); }, ELECTION_MS).unref?.();
setInterval(() => { if (leader) void sweepHealthRetention(); }, DAY_MS).unref?.();
setInterval(() => { if (leader) void reaskAttributionTokens(); }, 60_000).unref?.();
setInterval(() => { if (leader) void refreshFoodCatalog(); }, HOUR_MS).unref?.();
setInterval(() => { if (leader) void sweepMealUndo(); }, HOUR_MS).unref?.();
// The matcher index is per-PROCESS, but the snapshot load is leader-only: every replica rebuilds
// its own hourly, so a non-leader's index is never older than an hour plus a boot.
setInterval(() => {
  void store.refreshFoodIndex().catch((e: unknown) => {
    console.error(`[eait] food index rebuild failed: ${(e as Error)?.message ?? e}`);
  });
}, HOUR_MS).unref?.();

// The canned verifier trusts a token of the form `demo:<provider>:<subject>` so the sign-in
// flows can be driven without Apple or Google credentials. It is wired under `--demo` and under
// `--auth demo`; the real verifier checks signature, issuer, audience and expiry against the
// provider's JWKS.
const verifier: Verifier = cannedAuth
  ? {
      async verify(provider, idToken) {
        const [marker, p, subject] = idToken.split(":");
        if (marker !== "demo" || p !== provider || !subject) throw new AuthError("demo-token-invalid");
        // AN ADDRESS, BECAUSE A REAL TOKEN CARRIES ONE. Without it no demo run, no E2E flow and no
        // demo `/start` sign-in ever executes the write that stores it — the suite would be green
        // over a code path it never enters. Same rule the demo analyzer learned: a fake may be
        // POORER than the real thing, never different in a way a test can see. Derived from the
        // subject so two demo identities are two addresses, and on `example.com`, which RFC 2606
        // reserves precisely so nothing can be delivered to it.
        return { provider, subject, email: `${provider}-${subject}@example.com` };
      },
      // Not faked. Apple's notification is a signature from Apple or it is nothing, and a demo
      // server that accepted an unsigned one would be a place to develop against a check that
      // does not exist. The route is 404 anyway unless an audience is configured.
      async verifyAppleNotification() { throw new AuthError("demo-notification-unsupported"); },
    }
  : remoteVerifier({
      appleAudiences: config.appleAudiences,
      googleAudiences: config.googleAudiences,
    });

// ── Push: the per-minute tick ────────────────────────────────────────────────────────────────
//
// Every account dates its day in ITS OWN zone (`users.timezone`, reported by the app on open;
// `config.timezone` when it has not), so there is no single 20:30 to arm a timer for. A tick every
// minute asks each account whether its local clock has passed the evening line (two-hour catch-up,
// then the night is dropped), and `push_claim` is what makes that safe to repeat and safe on two
// replicas: the day is claimed before the send, and a second claim is refused. Receipts are read on
// the same beat, once Expo has had time to produce them, from the `send_log` rows still `accepted`.
if (config.pushEnabled) {
  const TICK_MS = 60_000;
  // A tick that outlives its minute (a slow push service, a big audience) must not be joined by the
  // next one: two overlapping ticks would compose, and race the claim, for the same accounts.
  let ticking = false;
  setInterval(() => {
    // The leader alone ticks; the claim is the backstop for a handover mid-minute.
    if (!leader || ticking) return;
    ticking = true;
    void (async () => {
      try {
        await pushTick(deps);
        // The web half of the per-meal reminders (#2149): its own senders, one claim per slot and day.
        await mealSlotTick(deps);
        // After the sweep: its rank-ordered claims for this minute are already made.
        await runCampaigns(deps);
        await collectPushReceipts(deps);
      } catch (e) {
        // One bad minute must not take the timer with it.
        console.error(`[eait] push tick failed: ${(e as Error)?.message ?? e}`);
      } finally {
        ticking = false;
      }
    })();
  }, TICK_MS).unref?.();
  console.log("[eait] push tick armed (every minute, per-account local time)");
}

/**
 * The web onboarding's providers, canned under `--demo` for the same reason the verifier above is.
 *
 * The verifier alone was not enough to make `/start` walkable without credentials: the first thing
 * that surface does is send the browser to Google or Apple, and neither of them will authorise
 * against a client id that does not exist. So the authorize endpoint is this process's own
 * `/demo/authorize`, which bounces straight back to the callback, and the exchange returns the token
 * shape the demo verifier above accepts.
 *
 * THE SUBJECT IS THE CODE, which is what makes the flow useful rather than merely green: signing in
 * twice with the same subject is the returning user, and two subjects are two accounts. Wired ONLY
 * under `--demo`; a production process builds these from real credentials in `createRouter`.
 */
const demoProviders: Partial<Record<WebProvider, WebSignInProvider>> = {
  apple: demoProvider("apple"),
  google: demoProvider("google"),
};
function demoProvider(name: WebProvider): WebSignInProvider {
  return {
    clientId: `demo-${name}`,
    authorizeEndpoint: `http://${config.host}:${config.port}/demo/authorize`,
    extraAuthorizeParams: { provider: name },
    // Served by this process, so `/start` does not measure it against Apple's and Google's rules
    // about the origin — the thing that would refuse an http callback is Google, and Google is not
    // in this flow.
    local: true,
    async exchange(code) { return `demo:${name}:${code}`; },
  };
}

const router = createRouter(deps, store, verifier, {
  draining: () => draining,
  ...(demo ? { webProviders: demoProviders } : {}),
});

// ── The demo-only account lookup ─────────────────────────────────────────────────────────────
//
// `GET /demo/user-id?provider=apple&subject=…` → `{ "userId": "…" }`, or 404.
//
// WHY IT EXISTS. A RevenueCat delivery names the account by OUR user id, and RevenueCat cannot
// reach a laptop — so the paywall E2E flow has to post that delivery itself, through the real
// route, past the real credential check. Nothing in the app shows a user id (deliberately: it is
// an account key, not a support code), so the flow has no way to learn which account it is in.
// This answers that, for an identity the flow itself chose a moment earlier by signing in.
//
// WHY IT IS SAFE. It is composed in HERE, under `--demo`, and `api/routes.ts` has never heard of
// it: a production process does not route this path at all, it 404s in the router like any other
// unknown one. It reads, and only a user id — which on a demo server names an in-memory account
// created by the flow itself, thirty seconds earlier, holding canned data.
const handle: typeof router = demo
  ? async (req, server) => {
      const url = new URL(req.url);

      // The canned consent screen. It echoes `state` — which is the whole of what the callback
      // checks — and hands back a code that IS the subject.
      //
      // IT ASKS WHO YOU ARE, because on a demo server the subject is the account: signing in twice
      // with the same one is the returning user, two are two accounts, and the same string under
      // both providers is TWO accounts rather than one. That is the behaviour `/start` exists to be
      // walked against, and a page that picked a fixed subject would hide all of it. `?subject=`
      // skips the form, which is what a script uses.
      if (url.pathname === "/demo/authorize") {
        const subject = url.searchParams.get("subject");
        const provider = url.searchParams.get("provider") ?? "";
        if (subject === null) {
          const hidden = ["redirect_uri", "state", "provider"].map((k) =>
            `<input type="hidden" name="${k}" value="${(url.searchParams.get(k) ?? "")
              .replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">`).join("");
          return new Response(
            // The empty data: icon the other three shells carry, for the same reason: without it
            // Chrome asks this origin for /favicon.ico, `resolveUserId` answers 401 before anything
            // can 404 it, and every local sign-in leaves an error in the console. A console that
            // always has an error in it is a console nobody reads.
            `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">` +
            `<link rel="icon" href="data:,">`
            + `<body style="font:16px system-ui;max-width:22rem;margin:3rem auto">`
            + `<h1 style="font-size:1.1rem">Demo ${provider} sign-in</h1>`
            + `<p>Any string. The same one twice is the same account.</p>`
            + `<form>${hidden}<input name=subject value="demo-subject" autofocus `
            + `style="font:inherit;width:100%;padding:.5rem"><button style="font:inherit;`
            + `margin-top:.5rem;padding:.5rem 1rem">Continue</button></form>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        back.searchParams.set("code", subject === "" ? "demo-subject" : subject);
        return new Response(null, { status: 303, headers: { location: back.toString() } });
      }

      // The fault-injection hook (ieat-app#1178). POST arms, GET lists, DELETE clears; the next
      // request then spends whatever was armed. The spec and why it exists live in `faults.ts`.
      // Composed here like the two routes above it: a production process does not route this path,
      // so there is no second thing to keep from reaching production.
      if (url.pathname === "/demo/fault") {
        if (req.method === "GET") return Response.json(demoFaults());
        if (req.method === "DELETE") { clearDemoFaults(); return Response.json([]); }
        if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
        const fault = parseDemoFault(await req.json().catch(() => null));
        if (typeof fault === "string") return Response.json({ error: fault }, { status: 400 });
        armDemoFault(fault);
        return Response.json(fault);
      }

      // The campaign-code seed (calodex#993). POST writes one row, exactly where the operator's
      // insert would put it — a browser flow cannot reach the store any other way, and the redeem →
      // checkout path is only real with a row in it. Same shape as the fault hook: composed here,
      // under `--demo`, so a production process does not route the path at all.
      if (url.pathname === "/demo/promo-code") {
        if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
        const body = await req.json().catch(() => null) as Record<string, unknown> | null;
        const kind = body?.kind;
        if (typeof body?.code !== "string" || (kind !== "free" && kind !== "discount" && kind !== "trial")) {
          return Response.json({ error: "code and kind (free|discount|trial) are required" }, { status: 400 });
        }
        const str = (v: unknown): string | null => typeof v === "string" && v !== "" ? v : null;
        const numOrNull = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;
        await store.putPromoCode({
          code: body.code.toUpperCase(), kind,
          days: numOrNull(body.days), discountCode: str(body.discountCode), percent: numOrNull(body.percent),
          checkoutUrl: str(body.checkoutUrl), expiresAt: str(body.expiresAt), maxRedemptions: numOrNull(body.maxRedemptions),
        });
        return Response.json({ code: body.code.toUpperCase() });
      }

      // The ordered experiment one e2e flow walks (ieat-app#2788): POST starts it (idempotent),
      // DELETE stops it. `dev/seed.ts` says why it is on demand rather than seeded at boot.
      if (url.pathname === "/demo/order-experiment") {
        const { seedOrderedExperiment, stopOrderedExperiment } = await import("./dev/seed.ts");
        if (req.method === "POST") {
          const e = await seedOrderedExperiment(store);
          return Response.json({ id: e.id, lang: e.lang, order: e.variants.find((v) => v.order)?.order ?? null });
        }
        if (req.method === "DELETE") return Response.json({ stopped: await stopOrderedExperiment(store) });
        return new Response("method not allowed", { status: 405 });
      }

      const fault = takeDemoFault(url.pathname, req.method);
      if (fault !== null) {
        if (fault.kind === "answer" || fault.kind === "malformed") return demoFaultResponse(fault);
        // `slow` still gets the real answer — only late, which is the whole of the busy window.
        if (fault.kind === "slow") {
          await new Promise((r) => setTimeout(r, fault.ms));
          return router(req, server);
        }
        // `expired`: the proposal this request writes lands already timed out (`chat-expired`).
        // `config.pendingTtlMs` is the mutable engine input, borrowed for the one request — the
        // same override `demoConfig` can make permanent with EAIT__BACKEND__PENDING_TTL_MINUTES=0.
        const ttl = deps.config.pendingTtlMs;
        deps.config.pendingTtlMs = 0;
        try {
          return await router(req, server);
        } finally {
          deps.config.pendingTtlMs = ttl;
        }
      }

      if (url.pathname !== "/demo/user-id") return router(req, server);
      const provider = url.searchParams.get("provider");
      const subject = url.searchParams.get("subject") ?? "";
      if ((provider !== "apple" && provider !== "google") || subject === "") {
        return new Response("bad request", { status: 400 });
      }
      const userId = await store.userIdForIdentity(provider, subject);
      return userId === null
        ? new Response("not found", { status: 404 })
        : Response.json({ userId });
    }
  : router;

// Every replica runs queued jobs: the claim is in Postgres, so which one takes a job does not matter.
startJobs(deps);

// `--switch` (calodex_app#4126), applied before the listener opens so the first request sees it.
// `set_by` is a uuid on a real store, so a boot write names the nil id rather than an account.
const BOOT_SET_BY = "00000000-0000-0000-0000-000000000000";
for (const key of bootSwitches) {
  const saved = await saveSwitch(deps, key, true, BOOT_SET_BY);
  if (!saved.ok) {
    console.error(`[eait] --switch ${key} was not saved: ${saved.errors.join("; ")}`);
    process.exit(1);
  }
  console.log(`[eait] switch on at boot: ${key}`);
}

installBrandSource();
const server = Bun.serve({
  port: config.port,
  // Loopback by default. A process that binds 0.0.0.0 because nobody said otherwise is how a build
  // ends up reachable from the internet before its auth has been reviewed.
  hostname: config.host,
  // The real backstop for upload size — a client can lie about or omit Content-Length, so the
  // early check in the router is a courtesy and this is the guarantee.
  maxRequestBodySize: config.maxUploadBytes + 1024 * 1024,
  // `server` is passed through so the router can fall back to the socket peer when a request has no
  // `X-Forwarded-For`. In production every request has one — Caddy is the only way in — so this is
  // the local-development path, where it is the difference between per-address limits and one
  // shared bucket called "unknown".
  fetch: (req, server) => withRequestBrand(req, () => handle(req, server)),
});

// The banner NAMES both halves, because they are chosen separately now: a server that says
// "canned analyzer" while answering with a billed model is the one line nobody reads twice.
// Same for the third axis: a real store that trusts `demo:*` tokens says so at boot.
const mode = demo
  ? ` (demo: in-memory store, ${cannedLlm ? "canned" : "REAL, BILLED"} model)`
  : cannedAuth ? ` (canned auth, ${cannedLlm ? "canned" : "REAL, BILLED"} model)` : "";
console.log(`[eait] listening on http://${server.hostname}:${server.port}${mode}`);
console.log(`[eait] config ${JSON.stringify(redact(config))}`);

// ── The Telegram connector ───────────────────────────────────────────────────────────────────
//
// DORMANT UNLESS A TOKEN IS SET, and never under `--demo`: one line says which. It long-polls on
// the LEADER — a second replica running a second poll is a 409 from Telegram, and a deploy is
// when that second replica exists — so `telegram.on` runs inside the election above rather
// than here. The username getMe answers is written onto the config, which is what draws every
// Connect Telegram link.
if (!telegramConfigured) {
  console.log(`[eait] telegram connector off (${demo ? "--demo" : "EAIT__BACKEND__TELEGRAM_BOT_TOKEN unset"})`);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    // Unhealthy FIRST: the proxy's next health check pulls this replica out while the rest below
    // finishes, rather than traffic reaching a process that is half closed.
    // Then the listener stays open for `shutdownSettleMs`, so the proxy has seen the 503 before a
    // connection is refused (ieat-app#3108).
    // Stop accepting and claiming, let running jobs land, hand the rest back to the queue, then close.
    const stopping = leaveRotation({
      markDraining: () => (draining = true),
      settleMs: config.shutdownSettleMs,
      stop: () => server.stop(),
    });
    await drainJobs(deps, config.shutdownDrainMs);
    await stopping;
    // The connector before the pool: a handler still running holds the store, and it must finish
    // its turn before the pool it writes through is gone.
    await telegram.off();
    // Released, not left for a dead session to hand back: the next leader takes the singletons
    // at once instead of after the lock times out.
    await store.releaseLeadership();
    await store.close();
    process.exit(0);
  });
}
