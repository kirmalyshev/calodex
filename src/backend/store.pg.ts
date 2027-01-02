// Postgres Store, on the builtin `Bun.sql` client. What runs in production.
//
// Two deliberate choices worth stating, both learned from eait:
//
//  1. `date` is stored as TEXT, not as a `date` column. The value is a calendar date in the user's
//     zone (`YYYY-MM-DD`), and handing it to a driver that round-trips through `Date` reintroduces
//     exactly the UTC-boundary bug the zone-aware computation exists to avoid.
//  2. The app NEVER creates the database. `migrate()` creates tables inside a database that must
//     already exist. eait shipped auto-create once and it was silent data loss: a container rebuilt
//     from another branch opened a brand-new empty database, so every user was unknown and
//     re-onboarded from scratch, with the real rows still sitting in the old database and nothing
//     in any log. An empty database is indistinguishable from every user having been wiped.

import { SQL, type TransactionSQL } from "bun";
import { AsyncLocalStorage } from "node:async_hooks";
import { PgBoss, fromBunSql } from "pg-boss";
import type { FunnelDimension, FunnelDimensions, FunnelFilters, MealReminders, PushKind, SavedMeal, SendKind, SendLogState } from "@eait/shared";
import type {
  DayTotals, FoodNutrient, FoodPortion, FoodRef, HealthDay, Lang, MealFocus, MealItem, MealLabel, MealMirrorRow, MealPortions, MealQuestion, StoredHealthWorkout,
  ExampleTable, MealRecord, MealVerdicts, NotificationCopySet, OffProduct,
  Barrier, CountedBefore, OnboardingContentSet, Profile, Provider, PushTemplateRow, Situation, Struggle, StreakGoal,
} from "@eait/shared";
import { BARRIERS, COUNTED_BEFORE, FUNNEL_DIMENSIONS, ONBOARDING_PLACES, HEALTH_FIELDS, LANGS, isMealReminders, PRODUCT_SOURCES, PROVIDERS, REFERRAL_ALPHABET, REFERRAL_CODE_LENGTH, SEARCH_FOLD_FROM, SEARCH_FOLD_TO, SITUATIONS, STREAK_GOALS, STRUGGLES, TRANSLATED_FOOD_LANGS, dateMinus, emptyHealthDay, foldSearchMarks, healthScore, localDate, migrateActivityLevel, pushSenderOf, signsIn, parseApp, parseChannel, ONBOARDING_EVENT_CONTEXT_KEYS } from "@eait/shared";
import {
  DEFAULT_SESSION_TTL_MS, hashToken, newSessionToken, sessionRefreshAfterMs,
} from "./auth/tokens.ts";
import { timingSafeEqual } from "./auth/timingsafe.ts";
import { syncShippedPrompts } from "./llm/prompt.ts";
import { buildFoodIndex, searchFoodForms, searchFoodWords, searchPairTargets, searchWordExtras, extraTail } from "./food-index.ts";
import { type ChatMessage,
  ADMIN_METRICS_MAX_DAYS, ADMIN_USER_PAGE_MAX,
  PORTION_PRIOR_ROWS, blankProfile, decidePurchase, decideReferralReward, decideTransfer, freeDays, mergeEntitlements, portionPriorsFrom, storeDeadline, type AdminUserRow, type FunnelAggregate,
  type AdminOnboardingAccount, type AdminOnboardingEvent, NO_EVENT_CONTEXT, type NullableEventContext,
  type OnboardingServedRecord, type OnboardingSurface,
  type MealPatch,
  type CampaignRow, type JobRecord, type OnboardingAssignment, type OnboardingExperiment, type OnboardingExperimentRules, type ScreenTemplateRecord, type OnboardingVariant, type PendingMeal, type PortionCorrection, type ProfilePatch, type PromptRevision, type PushPlatform, type PushStatRow, type SendLogRow, type Store, type SwitchFlip, type SwitchKey, type AdminValueKey,
  type ClockedEntitlement, type FreeDaysState, type ReferralRewardEvent, type ReferralRewardView, type StoreOptions, type StoredPhoto, type Acquisition, type PendingAttribution, type RevenueCatEventRow, type SponsorCode,
  type AdminRecognition, type AdminRecognitionListRow,
  PENDING_ATTRIBUTION_TRANSITIONS, pendingAttributionId,
  MCP_USED_REFRESH_MS, type McpTokenPair,
  HELD_ANSWER_SEQ_RESERVE, HELD_MESSAGE_TRANSITIONS, type HeldMessage, type HeldMessageState, type HeldLinePatch,
} from "./store.ts";

/**
 * The health metric columns, and every statement built from them.
 *
 * All derived from `HEALTH_FIELDS`, which is the one place a metric is declared. A hand-maintained
 * list here would be a second source of truth that drifts the first time somebody adds a metric and
 * edits only one of the two — and the failure is a number the app sends and the database silently
 * has no home for. The names come from our own constant and never from a request, which is what
 * makes them safe to interpolate into SQL.
 */
/**
 * The class half of every advisory key this server takes — 'eait' in hex — so its locks can
 * never collide with each other or with anybody else's. Key 0 is the migration lock, key 1 the
 * leader election; a new one takes the next number.
 */
const ADVISORY_CLASS = 1701149044;
const MIGRATION_LOCK_KEY = 0;
const LEADER_LOCK_KEY = 1;

const HEALTH_COLUMNS: readonly string[] = HEALTH_FIELDS.map((f) => f.key);

/** One `add column if not exists` per metric — the migration for a host that predates one. */
const HEALTH_COLUMN_DDL = HEALTH_COLUMNS
  .map((c) => `alter table health_days add column if not exists ${c} double precision;`)
  .join("\n");

const HEALTH_UPSERT = `
  insert into health_days (user_id, date, ${HEALTH_COLUMNS.join(", ")}, updated_at)
  values ($1, $2, ${HEALTH_COLUMNS.map((_, i) => `$${i + 3}`).join(", ")}, now())
  on conflict (user_id, date) do update set
    ${HEALTH_COLUMNS.map((c) => c === "workouts"
      ? `workouts = case when health_days.workouts_synced then health_days.workouts else excluded.workouts end`
      : `${c} = excluded.${c}`).join(", ")},
    updated_at = now()`;

/** Shape check for ids that get spliced into an array literal; every id here is one we issued. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A uuid[] literal, built by hand like `getMeals` (Bun.sql sends a JS array as a bare comma list). Only UUIDs get in. */
const uuidArray = (ids: string[]) => `{${ids.filter((id) => UUID.test(id)).join(",")}}`;

/**
 * EVERY TABLE WHOSE ROWS BELONG TO ONE ACCOUNT, and the column that says which.
 *
 * Row-level security is DEFENCE IN DEPTH and not a replacement for anything: every statement in
 * this file still carries its own `user_id = ?`, and `userId` still arrives as an argument resolved
 * from credentials. This is the second answer to the same question — the one that holds when a
 * predicate is forgotten, widened, or written against the wrong column.
 *
 * `users` is here keyed on `id`, because a user row IS the account; the rest key on `user_id`.
 * Absent on purpose, all four of them: `onboarding_content`, `notification_copy` and
 * `onboarding_examples` (one row each, id = 1, the same for everybody) and `llm_prompts` (one set of system prompts for the whole
 * instance, admin-edited, no account anywhere near it).
 *
 * A NEW USER-SCOPED TABLE ADDS ITS LINE HERE. The test that reads the CATALOG rather than this list
 * (`store.contract.test.ts`, "row-level security") is what makes that a rule rather than a hope: it
 * enumerates every table carrying a `user_id` and fails naming the one that has no policy.
 */
export const RLS_TABLES: Readonly<Record<string, string>> = {
  users: "id",
  tokens: "user_id",
  identities: "user_id",
  meals: "user_id",
  meal_photos: "user_id",
  pendings: "user_id",
  pairing_codes: "user_id",
  mcp_codes: "user_id",
  mcp_connections: "user_id",
  mcp_tokens: "user_id",
  mcp_undo: "user_id",
  mcp_undo_photos: "user_id",
  portion_corrections: "user_id",
  saved_meals: "user_id",
  analyses: "user_id",
  llm_calls: "user_id",
  recognitions: "user_id",
  onboarding_events: "user_id",
  onboarding_assignments: "user_id",
  onboarding_served: "user_id",
  chat_messages: "user_id",
  held_messages: "user_id",
  push_tokens: "user_id",
  push_slot: "user_id",
  push_claim: "user_id",
  send_log: "user_id",
  push_open: "user_id",
  campaign_send: "user_id",
  health_days: "user_id",
  health_workouts: "user_id",
  weights: "user_id",
  milestones: "user_id",
  turns: "user_id",
  revenuecat_events: "user_id",
  adservices_tokens: "user_id",
  // A grant and a share belong to the REFERRER — the account whose card counts them. Every write to
  // either that names another account (a grant, a merge) is unscoped and says why in `SCOPE`.
  referral_grants: "referrer_id",
  referral_events: "referrer_id",
  // A refund is the friend's own row.
  referral_refunds: "referred_id",
  // A free campaign code's redemption is the account's own row; `promo_codes` is nobody's.
  promo_redemptions: "user_id",
  // A merged-away id belongs to the account that absorbed it (#2694); read and written unscoped.
  merged_users: "into_id",
};

/**
 * What `mergeUsers` does with each user-scoped table when an anonymous session joins a real account.
 * `moves`: every row changes owner, run from this list. `own`: a rule of its own, written out in
 * `mergeUsers`. `dropped`: goes with the anonymous row, on purpose. A new table in `RLS_TABLES`
 * takes a line here, or `merge-rules.test.ts` names it: a forgotten one is data lost at sign-in.
 */
export const MERGE_TABLES: Readonly<Record<string, "moves" | "own" | "dropped">> = {
  users: "own", meals: "own", meal_photos: "moves", pendings: "moves", portion_corrections: "moves", saved_meals: "own",
  analyses: "moves", llm_calls: "moves", recognitions: "moves", turns: "own",
  onboarding_events: "moves", onboarding_assignments: "own", onboarding_served: "moves", chat_messages: "moves",
  // The same client id on both sides cannot happen from one phone; if it ever does, the survivor's row stands.
  held_messages: "own",
  // An address, not a credential: the same phone is now signed into the real account.
  push_tokens: "moves",
  push_slot: "own", push_claim: "own", send_log: "moves", push_open: "moves", campaign_send: "own",
  health_days: "own", health_workouts: "own", weights: "own", milestones: "own",
  revenuecat_events: "moves", adservices_tokens: "moves",
  referral_grants: "own", referral_events: "own", referral_refunds: "own", promo_redemptions: "own", merged_users: "own",
  // Deleted, never moved: what let somebody into the emptied account must not open the real one.
  tokens: "own", identities: "own",
  // A ten-minute code for the account that is going.
  pairing_codes: "dropped",
  // An assistant is let into the account that consented, and only a signed-in one can. Moved, it would
  // open the real account to a consent its owner never gave.
  mcp_codes: "dropped", mcp_connections: "dropped", mcp_tokens: "dropped",
  mcp_undo: "dropped", mcp_undo_photos: "dropped",
};

/**
 * The same for every column of `users`, the row that is deleted. `profile`: an answer or a setting,
 * carried by the sign-in's overlay (`engine/identity.ts`) or not at all. `own`: moved by a statement
 * in `mergeUsers`. `kept`: the surviving account's own value stands and this one goes.
 */
export const MERGE_COLUMNS: Readonly<Record<string, "profile" | "own" | "kept">> = {
  lang: "profile", goal: "profile", sex: "profile", birth_year: "profile", height_cm: "profile", weight_kg: "profile",
  target_weight_kg: "profile", activity: "profile", pace: "profile", units: "profile", struggles: "profile", counted_before: "profile",
  barriers: "profile", situations: "profile", streak_goal_days: "profile", fiber_goal_g: "profile", sugar_goal_g: "profile",
  sodium_goal_mg: "profile", milestone_celebrations: "profile", streak_on_home: "profile", addback_burned: "profile",
  addback_rollover: "profile", meal_focus_offer: "profile", country: "profile", restrictions: "profile", medical_limitations: "profile",
  food_allergies: "profile", product_limitations: "profile", onboarded_at: "profile", filled_fields: "profile", weight_measured_at: "profile",
  first_verdict_at: "own", free_analyses: "own", push_daily_max: "own", timezone: "own", timezone_by: "own", web_attribution_consent: "own",
  push_off_at: "own", push_offers_at: "own", meal_reminders: "own",
  entitlement_expires_at: "own", entitlement_product_id: "own", entitlement_event_at: "own", entitlement_lifetime_product_id: "own",
  entitlement_lifetime_event_at: "own", entitlement_trial: "own", entitlement_expires_event_at: "own", entitlement_sandbox: "own", entitlement_store: "own",
  acq_source: "own", acq_campaign: "own", acq_adgroup: "own", acq_keyword: "own", acq_via: "own",
  referred_by: "own", referred_at: "own", bonus_until: "own", referral_banked_days: "own",
  id: "kept", device_id: "kept", created_at: "kept", referral_code: "kept",
  // Granted out of band; a merge must not carry one (see the column).
  role: "kept", staff: "kept", tester: "kept",
  // Reported again by the next request of the build that is signing in.
  channel: "kept", channel_first: "kept",
  // Stamped on the surviving account by the sign-in itself (`recordConsent`).
  terms_accepted_at: "kept", marketing_consent_at: "kept",
  // The ledger of the day belongs to the account whose days they are; `last_notified_date` is `push_slot`'s old home.
  closed_day_evaluated: "kept", last_notified_date: "kept",
};

/**
 * The policies, and the three decisions inside them.
 *
 * FORCE, NOT JUST ENABLE. `enable row level security` alone is decorative here, because the backend
 * creates its own tables and therefore OWNS them, and an owner is exempt from its own policies
 * unless they are forced. A superuser is exempt even then, which is why `src/scripts/db.sh` gives
 * the development database to a plain `eait_app` role rather than to the image's superuser, and why
 * the test suite refuses to claim anything while connected as a role that bypasses.
 *
 * THE KEY IS A TRANSACTION-LOCAL SETTING, never a session one. `Bun.sql` pools, so a connection is
 * handed to the next caller the moment a query finishes; a session-level `app.user_id` would make
 * them whoever set it last. The WRAPPER at the bottom of this file sets it with
 * `set_config(…, true)` inside `pool.begin`, and it dies with the transaction — a leaked GUC is
 * worse than no policy at all.
 *
 * A TRANSACTION THAT DECLARES NOTHING SEES NOTHING. `app_user_id()` is null while `app.user_id` is
 * unset, `column = null` is null, and a policy that is not true refuses — so the DEFAULT IS DENY,
 * and a statement reaches a row only by declaring whose row it is. That is the whole point: a read
 * that forgets its own `user_id = ?` returns nothing rather than returning everybody.
 *
 * The statements that belong to no single account — resolving a user from a credential, the
 * RevenueCat webhook, `mergeUsers` moving rows between two, the admin surface, the nightly sweeps —
 * declare `app.unscoped` instead. That is an EXPLICIT, GREPPABLE escape and not a default: every
 * one is named in `SCOPE`, and a reviewer can ask of each entry why it is there.
 */
/**
 * Bumped whenever the policy body below changes. It is written as a comment on each policy and
 * compared on every boot: equal means the database already carries THIS policy and the DDL is
 * skipped entirely, which is what keeps a routine boot from taking fourteen exclusive locks.
 * Forgetting to bump it after an edit leaves every existing database on the old policy.
 */
const POLICY_VERSION = "v1";

const RLS_DDL = `
-- One reader for the setting, so the policies below say what they mean and there is one place the
-- name 'app.user_id' is written. NULLIF because current_setting answers '' (not null) for a setting
-- that has been set and reset inside a session; both mean "nobody said".
create or replace function app_user_id() returns uuid language sql stable as $fn$
  select nullif(current_setting('app.user_id', true), '')::uuid
$fn$;
-- The escape, and it has to be a setting of its own rather than a magic user id: a sentinel uuid
-- would be a value these tables could actually hold, and "the row owned by the sentinel" is a row
-- somebody could go on to create.
create or replace function app_unscoped() returns boolean language sql stable as $fn$
  select coalesce(current_setting('app.unscoped', true), '') = 'on'
$fn$;
` + Object.entries(RLS_TABLES).map(([table, column]) => `
-- GUARDED, AND THE GUARD IS THE POINT. \`alter table\` takes ACCESS EXCLUSIVE even when the flag it
-- sets is already set, because the lock is taken before the check -- and a queued ACCESS EXCLUSIVE
-- blocks every lock request behind it. Unguarded, this ran on all fourteen tables on every boot, so
-- a deploy overlapping the nightly \`pg_dump\` either stalled the whole database until the dump
-- finished or, with the \`lock_timeout\` the migration sets, failed and kept failing for that whole
-- window. Reading pg_class and pg_policy locks neither table, so a boot with nothing to do now
-- takes nothing and succeeds straight through a running dump.
--
-- THE MARKER IS A COMMENT ON THE POLICY, not the policy's existence: the body below can change, and
-- "a policy is there" would then leave the OLD one in place for good. Change the \`using\`/\`with
-- check\` expression and you must bump POLICY_VERSION, which is what makes every database recreate
-- it. Still dropped and recreated rather than altered, inside the implicit transaction the whole
-- schema string runs in, so there is no instant at which the table is live with no policy on it.
do $do$
begin
  if (select relrowsecurity and relforcerowsecurity from pg_class where oid = '${table}'::regclass)
     and (select obj_description(p.oid, 'pg_policy') from pg_policy p
           where p.polrelid = '${table}'::regclass and p.polname = '${table}_app_user')
         is not distinct from '${POLICY_VERSION}'
  then return;
  end if;
  alter table ${table} enable row level security;
  alter table ${table} force row level security;
  drop policy if exists ${table}_app_user on ${table};
  create policy ${table}_app_user on ${table}
    using (app_unscoped() or ${column} = app_user_id())
    with check (app_unscoped() or ${column} = app_user_id());
  comment on policy ${table}_app_user on ${table} is '${POLICY_VERSION}';
end $do$;`).join("\n");

/**
 * The DDL `migrate()` applies, exported so a test can read what the database will accept without
 * needing a database. `prompt.schema.test.ts` is the one reader.
 */
export const SCHEMA = `
create table if not exists users (
  id                  uuid primary key,
  device_id           text unique not null,
  lang                text not null default 'en',
  goal                text,
  sex                 text,
  birth_year          integer,
  height_cm           double precision,
  weight_kg           double precision,
  target_weight_kg    double precision,
  activity            text,
  pace                text,
  country             text,
  restrictions        text[] not null default '{}',
  medical_limitations text,
  food_allergies      text,
  product_limitations text,
  onboarded_at        timestamptz,
  created_at          timestamptz not null default now()
);
-- Fields the SYSTEM filled rather than the user answered (ieat-app#2676). Empty by default, so every
-- existing row reads as answered. Read by isAnswered/resume on every client and by the merge.
alter table users add column if not exists filled_fields text[] not null default '{}';
-- When weight_kg was MEASURED, not when the row was written. Settles the race between a manual
-- edit and an Apple Health import: whichever measurement is newer wins, so a sync cannot revert a
-- number the user just typed and a stale import cannot overwrite a deliberate correction.
-- Added separately so a host deployed before this exists gains it on the next boot.
alter table users add column if not exists weight_measured_at timestamptz;

-- WHAT THIS ACCOUNT IS ALLOWED TO BE (#391a). 'user' or 'admin', defaulted and NOT NULL, so an
-- account can never present an absent role: a gate written role <> 'user' would otherwise read a
-- null as an admin. Deliberately absent from PROFILE_COLUMNS, so nothing a request carries may
-- write it, and absent from the column list mergeUsers copies, so a merge cannot carry a grant
-- from an anonymous session into somebody else's account. Granted out of band only, at boot, from
-- a UUID in configuration.
--
-- (No backticks anywhere in this file's SQL: it is one template literal, and a backtick ends it.)
alter table users add column if not exists role text not null default 'user';

-- Staff (eait#531): a test send may reach the account and a staffOnly segment selects it. Set in the
-- admin users list only; absent from PROFILE_COLUMNS and from mergeUsers, like role.
alter table users add column if not exists staff boolean not null default false;

-- Onboarding v2 (S5, #82). units is the cm|ft,in / kg|lb display toggle — storage stays metric,
-- this is presentation only. struggles is the "what's been hard" picks in LIST order and is
-- NULLABLE on purpose: null is "the question was never asked" — what resume checks — while '{}'
-- is "asked, nothing picked". A not-null-with-default would erase that distinction.
alter table users add column if not exists units text;
alter table users add column if not exists struggles text[];

-- Onboarding polish (eait#719): the counted-before single pick and the barriers/situations chip
-- lists. All three NULLABLE on the struggles rule — null is "never asked", '{}' is "asked,
-- nothing picked".
alter table users add column if not exists counted_before text;
alter table users add column if not exists barriers text[];
alter table users add column if not exists situations text[];

-- The streak length the user aims for (7, 14 or 30 days). NULL = never asked, which is what resume
-- checks; Home's streak chip reads it. The vocabulary is checked on the write (engine/profile.ts)
-- and again on the read, so a value from a newer binary is unrenderable here, not wrong.
alter table users add column if not exists streak_goal_days integer;

-- Fibre, sugar and sodium goal overrides (ieat-app#914). NULL = the default in shared/micro-goals.ts.
alter table users add column if not exists fiber_goal_g integer;
alter table users add column if not exists sugar_goal_g integer;
alter table users add column if not exists sodium_goal_mg integer;

-- Milestones' two switches (ieat-app#1395). Booleans that default to ON, so a row from before them
-- reads as the product's default rather than as a user who turned something off.
alter table users add column if not exists milestone_celebrations boolean not null default true;
alter table users add column if not exists streak_on_home boolean not null default true;
-- The day's extra burn added to that day's goal (ieat-app#911). ON by default, like the two above.
alter table users add column if not exists addback_burned boolean not null default true;
-- Yesterday's unspent plan rolled into today's goal (ieat-app#912). ON by default, like the rest.
alter table users add column if not exists addback_rollover boolean not null default true;
alter table users add column if not exists meal_focus_offer boolean not null default true;

-- The closed-day badges' morning throttle (ieat-app#4591): the local date this account's
-- closed-day evaluation last ran for, written AFTER the evaluation it stamps. Null reads as never.
alter table users add column if not exists closed_day_evaluated text;

-- The evening line's dedupe (#414): the local date this account was last CLAIMED for a send,
-- stamped atomically before the push goes out. Two replicas racing the sweep — or this one
-- restarted across 20:30 — cannot each send it, because the claim is the row, not a timer in one
-- process. A claim, not a send: a crash in the gap costs that night, never a second message.
alter table users add column if not exists last_notified_date text;

-- Push p1 (ieat-app#1765). The one-a-day rule becomes one lock for EVERY sender: a row per
-- (user, LOCAL day), first insert wins. users.timezone is the IANA zone the app reported on open;
-- null falls back to the instance zone. last_notified_date stays as a column (a rollback of the
-- code finds it) but nothing writes it any more; its state moves into push_slot once, below.
alter table users add column if not exists timezone text;
-- Which client reported it, app or web; null is a row older than this column with no phone (filled below push_tokens). A browser never replaces a phone.
alter table users add column if not exists timezone_by text;
create table if not exists push_slot (
  user_id    uuid not null references users(id) on delete cascade,
  local_date text not null,
  kind       text not null check (kind in ('trial','streak','evening','onboarding','campaign')),
  ref        text,
  created_at timestamptz not null default now(),
  primary key (user_id, local_date)
);
-- ieat-app#1965: no cross-sender cap. One row per (account, LOCAL day, SENDER): a sender sends once a
-- day for its own reason; the only bound is users.push_daily_max (null: none). push_slot above is
-- written only by the tick's scheduled sender while a build that still reads it can run.
create table if not exists push_claim (
  user_id    uuid not null references users(id) on delete cascade,
  local_date text not null,
  sender     text not null,
  kind       text not null check (kind in ('trial','streak','evening','onboarding','campaign','meal')),
  ref        text,
  created_at timestamptz not null default now(),
  primary key (user_id, local_date, sender)
);
alter table users add column if not exists push_daily_max integer check (push_daily_max is null or push_daily_max >= 0);
-- One row per message per device. id rides in the push data as sendId.
create table if not exists send_log (
  id            text primary key,
  user_id       uuid not null references users(id) on delete cascade,
  kind          text not null check (kind in ('trial','streak','evening','onboarding','campaign','meal','transactional')),
  ref           text,
  template_key  text not null,
  lang          text not null,
  variant       text,
  token         text not null,
  state         text not null check (state in ('queued','accepted','refused','delivered-to-apns','dead','dry','expired','would_have_sent')),
  ticket_id     text,
  receipt_error text,
  created_at    timestamptz not null default now(),
  receipt_at    timestamptz,
  delivered_at  timestamptz
);
-- A table made before the notification extension (ieat-app#1763) lacks the column.
alter table send_log add column if not exists delivered_at timestamptz;
-- The text as sent (#844): a template edit must not rewrite what an account was told.
alter table send_log add column if not exists title text;
alter table send_log add column if not exists body text;
-- A table made by the first push build carries the constraint without .expired.; widen it once.
-- Guarded on the definition so a normal boot takes no ACCESS EXCLUSIVE lock.
do $do$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'send_log'::regclass and conname = 'send_log_state_check')
     or exists (select 1 from pg_constraint where conrelid = 'send_log'::regclass and conname = 'send_log_state_check'
                and pg_get_constraintdef(oid) not like '%would_have_sent%') then
    alter table send_log drop constraint if exists send_log_state_check;
    alter table send_log add constraint send_log_state_check
      check (state in ('queued','accepted','refused','delivered-to-apns','dead','dry','expired','would_have_sent'));
  end if;
end
$do$;
-- ieat-app#2149: the web slot reminders are kind 'meal'. A table made before them carries the narrower
-- check; widen it once, guarded on the definition so a normal boot takes no ACCESS EXCLUSIVE lock.
-- push_slot keeps its own list: a meal slot never writes it (it is the old build's scheduled-message
-- fallback, and a meal reminder must not take the evening line's day from it).
do $do$
begin
  if exists (select 1 from pg_constraint where conrelid = 'push_claim'::regclass and conname = 'push_claim_kind_check'
             and pg_get_constraintdef(oid) not like '%meal%') then
    alter table push_claim drop constraint push_claim_kind_check;
    alter table push_claim add constraint push_claim_kind_check
      check (kind in ('trial','streak','evening','onboarding','campaign','meal'));
  end if;
  if exists (select 1 from pg_constraint where conrelid = 'send_log'::regclass and conname = 'send_log_kind_check'
             and pg_get_constraintdef(oid) not like '%meal%') then
    alter table send_log drop constraint send_log_kind_check;
    alter table send_log add constraint send_log_kind_check
      check (kind in ('trial','streak','evening','onboarding','campaign','meal','transactional'));
  end if;
end
$do$;
create index if not exists send_log_user_idx on send_log(user_id, created_at desc);
-- The admin's opens view reads a window of ALL accounts' sends by time.
create index if not exists send_log_created_idx on send_log(created_at);
create index if not exists send_log_receipt_idx on send_log(created_at) where state = 'accepted' and receipt_at is null;
-- One row per (account, send) the phone reported opened: the primary key is the dedup, and the FK to
-- send_log is the ownership, since the insert selects through it (an id from another account matches
-- nothing). Gone with the send, and with the account.
create table if not exists push_open (
  user_id   uuid not null references users(id) on delete cascade,
  send_id   text not null references send_log(id) on delete cascade,
  opened_at timestamptz not null default now(),
  action    text not null check (action in ('tap','reply')),
  primary key (user_id, send_id)
);
-- Manual campaigns (ieat-app#1761). segment holds allowlisted predicates (shared/campaign.ts),
-- never SQL. campaign_send is the once-per-account guard; push_flags holds the global kill switch.
create table if not exists campaigns (
  id              text primary key,
  name            text not null,
  template_key    text not null,
  segment         jsonb not null default '{}'::jsonb,
  status          text not null check (status in ('draft','scheduled','running','paused','done','killed')),
  local_send_time text not null,
  rollout_pct     integer not null check (rollout_pct between 0 and 100),
  promotional     boolean not null default true,
  created_by      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
alter table campaigns add column if not exists variants integer not null default 1 check (variants between 1 and 4);
alter table campaigns add column if not exists holdout_pct integer not null default 0 check (holdout_pct between 0 and 10);
create table if not exists campaign_send (
  user_id     uuid not null references users(id) on delete cascade,
  campaign_id text not null references campaigns(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, campaign_id)
);
create table if not exists push_flags (
  name  text primary key,
  value boolean not null
);
-- The switch-over day cannot double-send: whoever the old code claimed for, the new code finds claimed.
insert into push_slot (user_id, local_date, kind, ref)
  select id, last_notified_date, 'evening', 'evening' from users where last_notified_date is not null
  on conflict do nothing;

-- Targets v2 (decision 7): five activity levels became three — few / some / many — and every
-- stored value moves to the nearest of them; #1078 made it four — none / few / some / many — so
-- the bottom pair lands on 'none' now, which carries the same 1.2 the old 'few' did. Idempotent
-- rather than guarded: none of these WHERE clauses matches a live id, so the hundredth boot
-- rewrites nothing, and the one place the mapping is authored is migrateActivityLevel in shared —
-- a row written in the window between this backfill and an old build still serving is coerced by
-- rowToProfile instead of migrated here.
update users set activity = 'none' where activity in ('sedentary', 'light');
update users set activity = 'some' where activity in ('moderate', 'active');
update users set activity = 'many' where activity = 'athlete';
-- #1078's own hop is different: 'few' is a LIVE id (it now means 1–2), so an unguarded rewrite
-- would clobber a genuine 1–2 answer on every boot that follows. ONE-SHOT, then, marked by a
-- comment on the column — the same marker idea POLICY_VERSION uses. A stored 'few' keeps its
-- multiplier only at 'none' (both are 1.2), so no stored profile's target moves; 'some' and
-- 'many' keep their ids and their factors. A 'few' written by an old build in the window after
-- this has run is the one case no rule can reach — see migrateActivityLevel.
do $do$
begin
  if (select col_description('users'::regclass, (
        select attnum from pg_attribute
        where attrelid = 'users'::regclass and attname = 'activity')))
      is distinct from 'activity-bands-4' then
    update users set activity = 'none' where activity = 'few';
    comment on column users.activity is 'activity-bands-4';
  end if;
end
$do$;

-- The paid tier, on the user row rather than in a subscriptions table.
--
-- Three columns because the resolved state is all anything asks for: when it lapses, what was
-- bought, and when the STORE generated the event that said so. That last one is the out-of-order
-- guard — webhook delivery is not ordered, and a cancellation generated before a renewal can
-- arrive after it. Same rule as weight_measured_at above: the newer event wins, not the later
-- write.
--
-- On the users table, so deleting a user takes the subscription state with it. A separate table
-- would leave a row naming an Apple transaction that belongs to somebody who asked to be erased.
-- (No backticks anywhere in here: this is a template literal and one would end it.)
alter table users add column if not exists entitlement_expires_at timestamptz;
alter table users add column if not exists entitlement_product_id text;
-- BEFORE THE BACKFILLS BELOW, WHICH READ IT. It was declared after them once, and the whole
-- server then failed to start against a database that did not already have it: a new dev
-- machine, CI given a clean Postgres, a restore into a fresh schema. Invisible everywhere the
-- column already existed, which is every environment that had ever run the older code.
alter table users add column if not exists entitlement_event_at timestamptz;
-- The perpetual unlock, kept APART from the subscription's expiry above: an account can hold
-- both, and one column carrying both meant a lifetime refund revoked a monthly still paid for.
--
-- ADDED AND BACKFILLED IN ONE BREATH, and the guard is the point. An intermediate version of this
-- code encoded the unlock as a NULL expiry on an existing record, so a database that ran it holds
-- lifetime customers this reader would otherwise see as having bought nothing.
--
-- The backfill must run EXACTLY ONCE, at the moment the column first appears, which is why it is
-- inside the not-exists branch rather than standing on its own. A refunded lifetime with no
-- subscription is expires_at null and lifetime_product_id null and has an event_at — the
-- same shape as an old-model lifetime, and indistinguishable from it. An unguarded backfill would
-- therefore re-grant every refunded lifetime, on every server start, forever.
--
-- On a database that only ever ran the released code this matches nothing: that version refused
-- every event with no expiry, so a stored record always carried a real date.
--
-- KNOWN AND ACCEPTED: the predicate cannot tell an old-model unlock from a new-model refunded one,
-- because both are a null expiry on an existing record. Its correctness rests entirely on firing
-- once, at the true first sight of this column. The only way to break that is to roll back to a
-- binary that predates the column, take a real lifetime purchase through the old code path while
-- the column sits there unknown to it, and roll forward — that purchase would go unbackfilled.
-- There is one compose deploy per host and no blue-green tooling here, so that sequence is not one
-- this system can perform today.
do $do$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = current_schema()
      and table_name = 'users' and column_name = 'entitlement_lifetime_product_id'
  ) then
    alter table users add column entitlement_lifetime_product_id text;
    update users set entitlement_lifetime_product_id = entitlement_product_id
     where entitlement_event_at is not null and entitlement_expires_at is null;
  end if;
end
$do$;

-- ONE CLOCK PER GRANT, for the same reason there is one column per grant.
--
-- The subscription and the unlock are separate event streams with independent timestamps, so a
-- single ordering key lets a newer event about one refuse an older, never-applied event about the
-- other — permanently, since the webhook answers 200 and nothing is redelivered. Measured before
-- this existed: a lifetime purchase delivered after a monthly cancellation was dropped outright,
-- and a renewal delivered late left the subscription's real end unrecorded, so refunding the
-- unlock revoked a month somebody had paid for.
--
-- entitlement_event_at stays, as the record's EXISTENCE marker and nothing else: it is the max of
-- the two, and it is what tells "bought something once" apart from "never bought".
do $do$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = current_schema()
      and table_name = 'users' and column_name = 'entitlement_expires_event_at'
  ) then
    alter table users add column entitlement_expires_event_at timestamptz;
    alter table users add column entitlement_lifetime_event_at timestamptz;
    -- SEED ONLY THE CLOCK WHOSE GRANT ACTUALLY EXISTS, and leave the other null.
    --
    -- Existing records carry one timestamp that governed both grants, but it belongs to whichever
    -- stream produced it. Stamping it onto both would give an ordinary subscriber a lifetime clock
    -- for a lifetime they never bought — and their first real unlock, if RevenueCat redelivers it
    -- late, would then be refused as older than an event that never happened. Charged, unlock never
    -- delivered, no retry: exactly the failure the two clocks were added to prevent, reintroduced
    -- by the migration that added them.
    --
    -- A null clock is not a missing value, it is the true statement that this stream has no history
    -- yet, and the guard accepts any first event against it.
    update users set entitlement_expires_event_at = entitlement_event_at
     where entitlement_event_at is not null and entitlement_expires_at is not null;
    update users set entitlement_lifetime_event_at = entitlement_event_at
     where entitlement_event_at is not null and entitlement_lifetime_product_id is not null;
  end if;
end
$do$;
-- REFERRALS (#899). The code is the account's own, made with the row and never changed: the
-- DEFAULT is what makes it, so every insert path gets one without naming it. The alphabet comes
-- from @eait/shared, the same constant normalizeReferralCode reads.
--
-- The loop is the collision handling: a code somebody holds is drawn again. Two inserts racing to
-- the same unseen code are left to the unique constraint, which fails one of them -- ponytail: at
-- a billion codes that is a sign-in retried once in a lifetime; a retry here if it ever is not.
create or replace function new_referral_code() returns text language plpgsql volatile as $fn$
declare
  code text;
begin
  loop
    select string_agg(substr('${REFERRAL_ALPHABET}', 1 + floor(random() * ${REFERRAL_ALPHABET.length})::int, 1), '')
      into code from generate_series(1, ${REFERRAL_CODE_LENGTH});
    exit when not exists (select 1 from users where referral_code = code);
  end loop;
  return code;
end
$fn$;
-- ADDED AND BACKFILLED IN ONE BREATH, at the column's first sight only, like the lifetime unlock
-- above. One row per statement: each update sees the codes the earlier ones took, where a single
-- update over the table would check every row against the same snapshot and could hand two
-- accounts one code.
do $do$
declare
  r record;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = current_schema()
      and table_name = 'users' and column_name = 'referral_code'
  ) then
    alter table users add column referral_code text;
    for r in select id from users loop
      update users set referral_code = new_referral_code() where id = r.id;
    end loop;
    alter table users alter column referral_code set default new_referral_code();
    alter table users alter column referral_code set not null;
    alter table users add constraint users_referral_code_key unique (referral_code);
  end if;
end
$do$;
-- Who referred this account. Set ONCE, by redeemReferral's guarded update; never by a PATCH,
-- which allowlists its columns. A referrer who deletes their account takes the link with them.
alter table users add column if not exists referred_by uuid references users(id) on delete set null;
create index if not exists users_referred_by_idx on users (referred_by) where referred_by is not null;
-- The referral week: the THIRD grant beside entitlement_expires_at and the lifetime unlock,
-- granted by this server rather than bought. Never touches entitlement_event_at, the
-- "bought something" marker, so a friend whose week ended is not lapsed.
alter table users add column if not exists bonus_until timestamptz;
-- When the code applied, stamped by the same guarded update. A payment from before it never pays
-- the referrer: grantReferralWeek compares the event's time against it inside its own insert.
alter table users add column if not exists referred_at timestamptz;
-- One row per friend whose first paid period earned their referrer a reward: the primary key is
-- what makes it once per friend, ever. days is the reward as granted (a week for monthly, two
-- for yearly), so weeks earned is a sum rather than a guess about which product it was.
create table if not exists referral_grants (
  referred_id uuid primary key references users(id) on delete cascade,
  referrer_id uuid not null references users(id) on delete cascade,
  event_at    timestamptz not null,
  days        integer not null
);
-- Campaign codes (S4, #3695): made by the operator, never by an account, so nobody's rows. A free code
-- grants days through users.bonus_until; a discount names the RevenueCat Web Billing discount code
-- the web checkout carries; a trial names the purchase link carrying its own trial. The code is stored upper-case.
create table if not exists promo_codes (
  code          text primary key,
  kind          text not null check (kind in ('free', 'discount', 'trial')),
  days          integer check (days > 0),
  discount_code text,
  percent       integer check (percent between 1 and 100),
  checkout_url  text,
  expires_at    timestamptz,
  max_redemptions integer check (max_redemptions > 0),
  check (kind <> 'free' or days is not null),
  constraint promo_codes_trial_shape_check check (kind <> 'trial' or (days is not null and checkout_url is not null))
);
-- A table made before TRIAL codes lacks the link and carries the narrower kind check. Widening the
-- check is expand-only: the previous build never writes a trial row, and existing rows satisfy it.
alter table promo_codes add column if not exists checkout_url text;
do $do$
begin
  if exists (select 1 from pg_constraint where conrelid = 'promo_codes'::regclass and conname = 'promo_codes_kind_check'
             and pg_get_constraintdef(oid) not like '%trial%') then
    alter table promo_codes drop constraint promo_codes_kind_check;
    alter table promo_codes add constraint promo_codes_kind_check check (kind in ('free', 'discount', 'trial'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'promo_codes'::regclass and conname = 'promo_codes_trial_shape_check') then
    alter table promo_codes add constraint promo_codes_trial_shape_check
      check (kind <> 'trial' or (days is not null and checkout_url is not null));
  end if;
end
$do$;
-- GitHub sponsor codes (calodex_app#4521): one per sponsor per kind (days). No account id: nobody's row.
create table if not exists sponsor_codes (
  sponsor_id  text not null,
  days        integer not null check (days > 0),
  login       text not null,
  code        text not null unique,
  sent_to     text,
  issued_at   timestamptz not null default now(),
  redeemed_at timestamptz,
  primary key (sponsor_id, days)
);
-- One FREE redemption per account, ever: the primary key. Deleted with the account.
create table if not exists promo_redemptions (
  user_id     uuid primary key references users(id) on delete cascade,
  code        text not null references promo_codes(code),
  redeemed_at timestamptz not null
);
create index if not exists promo_redemptions_code_idx on promo_redemptions (code);
create index if not exists referral_grants_referrer_idx on referral_grants (referrer_id);
-- The store transaction that earned the reward, so only ITS refund takes it back; and when that
-- happened. A revoked row stays: the primary key is what keeps that friend from earning it again.
alter table referral_grants add column if not exists transaction_id text not null default '';
alter table referral_grants add column if not exists revoked_at timestamptz;
-- One store subscription earns one referral, on whichever account it lands: Apple's
-- original_transaction_id is the subscription's own, the same across renewals and accounts.
-- '' is a delivery that named none, which is no subscription at all and so never collides.
alter table referral_grants add column if not exists original_transaction_id text not null default '';
create unique index if not exists referral_grants_subscription_key
  on referral_grants (original_transaction_id) where original_transaction_id <> '';
-- The grant's length before its last re-size to an earlier paid period, set by the same update
-- (the SET reads the row it locked), which is how the referrer's week moves by the difference.
alter table referral_grants add column if not exists resized_from integer;
-- Where a grant's days went (#899 review 3): 'banked' behind a subscription that was live at the
-- grant, or 'bonus' — the dated week. Every later move of the grant is made in the same bucket.
alter table referral_grants add column if not exists bucket text not null default 'bonus';
-- GUARDED: re-adding a check on every boot takes ACCESS EXCLUSIVE and scans the table. Only when
-- the constraint is missing or says something else (pg_constraint holds its canonical text).
do $do$
begin
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'referral_grants'::regclass and conname = 'referral_grants_bucket_check')
     is distinct from 'CHECK ((bucket = ANY (ARRAY[''bonus''::text, ''banked''::text])))'
  then
    alter table referral_grants drop constraint if exists referral_grants_bucket_check;
    alter table referral_grants add constraint referral_grants_bucket_check check (bucket in ('bonus', 'banked'));
  end if;
end
$do$;
-- Free days waiting behind a live subscription rather than dated: a date past this period's end
-- would be overtaken by the next renewal. They run from the subscription's end (referralBonusEnd);
-- a new period written after a lapse keeps only what the lapse left.
alter table users add column if not exists referral_banked_days integer not null default 0;
-- A refund can arrive before the payment it refunds. Every refunded transaction of a referred
-- account is kept here, and grantReferralWeek refuses one, so the late payment earns nothing.
-- The friend's account owns the row and takes it when it is erased: a store transaction id is a
-- purchase somebody made, and outliving them is not this table's job.
-- #2694: which account a sign-in merged a deleted anonymous one into. RevenueCat keeps naming the
-- anonymous id it was configured with, so a renewal after the merge names an account that no longer
-- exists; the webhook resolves it here. No foreign key on from_id (that row is gone by design).
-- Goes with the survivor. Read unscoped: the id in a webhook IS the message.
create table if not exists merged_users (
  from_id   uuid primary key,
  into_id   uuid not null references users(id) on delete cascade,
  merged_at timestamptz not null default now()
);
create index if not exists merged_users_into on merged_users (into_id);
create table if not exists referral_refunds (
  transaction_id text primary key,
  referred_id    uuid not null references users(id) on delete cascade,
  at             timestamptz not null
);
-- Counts, never people: a share is the label of the channel and the instant, no address, no
-- device, nothing about whoever it was sent to.
create table if not exists referral_events (
  id          bigserial primary key,
  kind        text not null,
  referrer_id uuid not null references users(id) on delete cascade,
  via         text not null,
  at          timestamptz not null
);
create index if not exists referral_events_referrer_idx on referral_events (referrer_id);
-- An open of the invite page is the referrer's too: the code it was opened for names them. Re-added
-- on every boot like food_ref's, so a database that first had only 'share' takes 'open'.
-- GUARDED like the grants' bucket check: only when missing or different, never a lock per boot.
do $do$
begin
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'referral_events'::regclass and conname = 'referral_events_kind_check')
     is distinct from 'CHECK ((kind = ANY (ARRAY[''share''::text, ''open''::text])))'
  then
    alter table referral_events drop constraint if exists referral_events_kind_check;
    alter table referral_events add constraint referral_events_kind_check check (kind in ('share', 'open'));
  end if;
end
$do$;
create index if not exists referral_events_at_idx on referral_events (at);
-- Referral redemption refusals, for the admin. No account at all: an unknown code belongs
-- to nobody, and the others would name the person who typed it.
create table if not exists referral_refusals (
  id     bigserial primary key,
  reason text not null check (reason in ('unknown', 'own', 'already', 'paid')),
  at     timestamptz not null
);
-- When the first-meal message was written, while there was one. Nothing writes it now; kept as history.
alter table users add column if not exists first_verdict_at timestamptz;
alter table users add column if not exists entitlement_event_at   timestamptz;
-- Whether the CURRENT period is a free trial. Defaults false, which is what a row written before
-- this column existed reads as -- and false is the safe direction: a trial reminder that never
-- arrives beats one telling somebody who pays that "the free trial ends".
alter table users add column if not exists entitlement_trial boolean not null default false;
-- How the app was distributed (ieat-app#2899), as the app reports it in x-eait-channel: the latest
-- in channel, the first ever in channel_first. CLIENT-REPORTED, so it classifies accounts in the
-- admin and gates nothing. NO BACKFILL: nothing on the server ever recorded the channel --
-- push_tokens.app is the BRAND, not the channel -- so every existing account starts unknown.
alter table users add column if not exists channel text check (channel in ('appstore', 'testflight', 'dev'));
alter table users add column if not exists channel_first text check (channel_first in ('appstore', 'testflight', 'dev'));
-- Where the account came from (ieat-app#3196). acq_via says who said so: 'adservices' is Apple's
-- answer to the app's attribution token and is never replaced; 'revenuecat' is RevenueCat's copy
-- from a webhook's subscriber attributes and fills only until Apple answers. Analytics only;
-- gates nothing. Absent from mergeUsers' plain column list: it moves by its own rule there.
alter table users add column if not exists acq_source   text;
alter table users add column if not exists acq_campaign text;
alter table users add column if not exists acq_adgroup  text;
alter table users add column if not exists acq_keyword  text;
alter table users add column if not exists acq_via      text check (acq_via in ('adservices', 'revenuecat'));
-- The /start consent banner's answer (ieat-app#3621), written at the mint and on every signed-in
-- answer or reset: null never asked. The RevenueCat webhook forwards a web purchase to AppsFlyer
-- only on true. Absent from PROFILE_COLUMNS, so no PATCH writes it; in mergeUsers a Decline on
-- either side wins and a lone answer carries over.
alter table users add column if not exists web_attribution_consent boolean;
-- Every RevenueCat webhook delivery (ieat-app#3196), beside the resolved entitlement on users.
-- Keyed on RevenueCat's event id, so a redelivery writes nothing. user_id is null for a delivery
-- that names no account of ours; otherwise it goes with the account and moves with a merge. In
-- RLS_TABLES. price is RevenueCat's USD figure. No subscriber attribute but the four acquisition
-- ones is kept: the rest can carry an email or a name.
create table if not exists revenuecat_events (
  id                          text primary key,
  user_id                     uuid references users(id) on delete cascade,
  type                        text not null,
  product_id                  text,
  period_type                 text,
  presented_offering_id       text,
  price                       double precision,
  currency                    text,
  price_in_purchased_currency double precision,
  store                       text,
  country_code                text,
  environment                 text,
  event_at                    timestamptz not null,
  received_at                 timestamptz not null default now(),
  acq_source                  text,
  acq_campaign                text,
  acq_adgroup                 text,
  acq_keyword                 text
);
create index if not exists revenuecat_events_user_idx on revenuecat_events(user_id, event_at);
-- AdServices tokens awaiting the server-side retry loop (calodex_app#4627). One row per install
-- token; the raw token exists ONLY while status is pending and is nulled by the same guarded write
-- that resolves, invalidates or expires the row. Terminal rows keep the state, never the token.
create table if not exists adservices_tokens (
  id              uuid primary key,
  user_id         uuid not null references users(id) on delete cascade,
  token           text,
  status          text not null check (status in ('pending', 'resolved', 'invalid', 'expired')),
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null,
  expires_at      timestamptz not null,
  claim_id        uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'pending' and token is not null)
      or (status <> 'pending' and token is null and claim_id is null))
);
create index if not exists adservices_tokens_due_idx on adservices_tokens(next_attempt_at) where status = 'pending';
-- Account deletion and merge address the rows by owner; the retry index above cannot serve either.
create index if not exists adservices_tokens_user_idx on adservices_tokens(user_id);
-- The promotion code a purchase redeemed (ieat-app#3604), RevenueCat's offer_code; null when none.
alter table revenuecat_events add column if not exists offer_code text;
-- Where the current subscription was bought, so a client can say where it is cancelled
-- (calodex_app#4899). Filled from the event log for rows older than the column; null when unknown.
alter table users add column if not exists entitlement_store text;
update users u set entitlement_store = (
  select e.store from revenuecat_events e
   where e.user_id = u.id and e.product_id = u.entitlement_product_id and e.store is not null
   order by e.event_at desc limit 1)
 where u.entitlement_store is null and u.entitlement_expires_at is not null;
-- Whether the most recently applied grant came from RevenueCat's SANDBOX. Added with its repair in
-- one step, so the heuristic below runs exactly once, on rows written BEFORE the column existed;
-- every grant written after that carries its own event's flag.
--
-- THE REPAIR, from a read-only look at production's entitlement records (6 records, read
-- 2026-11-15): a paid monthly or yearly period there is ~720h or ~8760h and the free trial is 72h,
-- while a TestFlight subscription renews DAILY. So a subscription record, not a trial and not a
-- lifetime, whose expiry sits between 1 and 48 hours after its own event is most likely sandbox.
-- BOUNDED to events before 2026-11-16, the window that evidence covers: a real subscriber who
-- turns auto-renew off in the last 48h of a period matches the same shape, and none could before
-- then, because the first App Store build went live on 2026-11-13. CEILING, all left false: a
-- record last written by an EXPIRATION (expiry at about its event time, real or sandbox), a
-- sandbox-tester account renewing every few minutes, and a sandbox trial.
do $do$
declare marked integer;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = current_schema()
      and table_name = 'users' and column_name = 'entitlement_sandbox'
  ) then
    alter table users add column entitlement_sandbox boolean not null default false;
    update users set entitlement_sandbox = true
     where not entitlement_trial and entitlement_lifetime_product_id is null
       and entitlement_expires_at is not null and entitlement_expires_event_at is not null
       and entitlement_expires_event_at < timestamptz '2026-11-16 00:00:00+00'
       and entitlement_expires_at - entitlement_expires_event_at between interval '1 hour' and interval '48 hours';
    get diagnostics marked = row_count;
    raise notice 'entitlement_sandbox repair: % rows marked sandbox', marked;
  end if;
end
$do$;
-- THE tester definition, held once (isTester in store.ts is the memory store's copy): a TestFlight
-- or development build as last reported, or a sandbox grant. The funnel and paid conversion leave
-- these accounts out by default; the experiment numbers always. A generated column added with
-- "if not exists" keeps the expression it was created with: changing the rule is a drop and re-add.
alter table users add column if not exists tester boolean
  generated always as (coalesce(channel in ('testflight', 'dev'), false) or entitlement_sandbox) stored;
-- The analyses the admin granted one account before a subscription is required. Null means none
-- (ieat-app#2364: there is no default sample).
alter table users add column if not exists free_analyses integer;

-- Bearer tokens, as SHA-256 hashes.
--
-- The column is token_hash and there is no column holding the token itself. A dump of this table
-- names accounts and login times; it does not let the reader become any of them. See
-- auth/tokens.ts for why a fast unsalted hash is the right shape for a 256-bit random value.
-- (No backticks in this string: it is a template literal, and one would end it.)
--
-- Expiry is measured from last_used_at, not from created_at. An idle lifetime signs out the phone
-- that was sold and never the person using the app every day.
create table if not exists tokens (
  token_hash   text primary key,
  user_id      uuid not null references users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
-- THIS token's idle lifetime, in milliseconds. NULL is the store's own, which is what every phone
-- holds; a number is a token minted to live less long than that (#407) — the browser's bearer,
-- which is re-minted from the session cookie on every page load and never needs six idle months.
--
-- bigint rather than integer: the shipped default is 180 days, which is 15.5 billion milliseconds
-- and eight times what int4 holds. Nothing writes that value here today, since the column is for
-- the SHORTER lifetimes — but a column whose type cannot hold the default is one that fails the
-- first time somebody stores it explicitly.
--
-- Added separately, like every other column here, so a host deployed before this gains it on boot.
alter table tokens add column if not exists ttl_ms bigint;
-- WHICH session this token was minted from, as the parent's hash — never the token. The browser's
-- bearer is minted from the session cookie, and "Sign out of this browser" (calodex_app#5534) ends the
-- cookie and every token that came from it, so the link has to live on the row. NULL is every token
-- minted before this column existed, every phone, and every session cookie itself.
alter table tokens add column if not exists parent_hash text;
-- Migration off the plaintext column, for a host deployed before this existed.
--
-- Lossless on purpose: the old rows hold the token itself, so its hash is computable and every
-- signed-in phone stays signed in across the deploy. The alternative — dropping the table — would
-- have signed out every user at once, and for an anonymous account that means the app trades its
-- device id for a new token silently, which is fine, while a signed-in one looks like it lost
-- everything until Apple is tapped again.
--
-- Guarded by a lookup rather than by "add column if not exists" alone, because on a FRESH database
-- the create above already made the right table and the update below would fail on a column that
-- has never existed. sha256() is built into Postgres 11+; no pgcrypto extension is involved.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = 'tokens' and column_name = 'token'
  ) then
    alter table tokens add column if not exists token_hash text;
    alter table tokens add column if not exists last_used_at timestamptz;
    update tokens set token_hash = encode(sha256(token::bytea), 'hex') where token_hash is null;
    -- Existing sessions start their idle clock from when they were issued. Anything already past
    -- the lifetime is refused on its next request and pruned then, which is correct.
    update tokens set last_used_at = created_at where last_used_at is null;
    -- Dropping the column drops the primary key that was on it. The new one goes on afterwards; a
    -- table of credentials without a unique constraint is a table that can hold two rows for one
    -- token pointing at two different users.
    alter table tokens drop column token;
    alter table tokens alter column token_hash set not null;
    alter table tokens alter column last_used_at set not null;
    alter table tokens alter column last_used_at set default now();
    alter table tokens add primary key (token_hash);
  end if;
end $$;

-- AFTER the migration, not before it. On an upgraded host the create above is a no-op, so
-- last_used_at does not exist until the block has run — and an index over a column that is not
-- there yet aborts the whole schema with "column last_used_at does not exist", on the one code path
-- a fresh database never takes. Found exactly that way.
create index if not exists tokens_user_idx on tokens(user_id);
create index if not exists tokens_last_used_idx on tokens(last_used_at);

-- Federated identities: 'device' | 'apple' | 'google'.
--
-- The UNIQUE constraint is the security boundary, not an optimisation: without it two accounts
-- could claim the same Apple subject and which one a sign-in reached would depend on row order.
create table if not exists identities (
  provider   text not null,
  subject    text not null,
  user_id    uuid not null references users(id) on delete cascade,
  linked_at  timestamptz not null default now(),
  primary key (provider, subject)
);
create index if not exists identities_user_idx on identities(user_id);

-- The address the provider vouched for, since 2026-09-06 (issue #95). NULLABLE and usually null:
-- Apple sends one only on the first authorization ever, so every account linked before the scope
-- was requested has none and never will. Goes with the account, because the row does.
alter table identities add column if not exists email text;

-- Exact-address admin searches are equality lookups on the normalized address; the partial index
-- keeps the usually-null Apple rows out of it.
create index if not exists identities_email_lower_idx on identities(lower(email)) where email is not null;

-- device_id predates the identities table. Kept nullable so a user who signs in with Apple on a
-- fresh install has an account without a fabricated device id.
-- (No backticks anywhere in this string: it is a template literal, and one would end it.)
alter table users alter column device_id drop not null;

create table if not exists meals (
  id            uuid primary key,
  user_id       uuid not null references users(id) on delete cascade,
  ts            timestamptz not null,
  date          text not null,
  is_food       boolean not null default true,
  items         jsonb not null default '[]',
  kcal          double precision not null default 0,
  protein_g     double precision not null default 0,
  carbs_g       double precision not null default 0,
  fat_g         double precision not null default 0,
  satfat_g      double precision not null default 0,
  fiber_g       double precision not null default 0,
  sugar_g       double precision not null default 0,
  sodium_mg     double precision not null default 0,
  verdicts      jsonb not null default '{}',
  confidence    text,
  notes         text,
  corrected     boolean not null default false,
  model         text
);
create index if not exists meals_user_date_idx on meals(user_id, date);
-- The question still open on a meal. Nullable and unread by every query but the row's own read:
-- a host that predates it has meals nobody was asked about, which is exactly what null means.
alter table meals add column if not exists question jsonb;
-- The phone break taken after the meal (ieat-app#2129): {minutes, completed}, null until one is recorded.
alter table meals add column if not exists focus jsonb;
-- Read off a nutrition label (ieat-app#2087): {servings}. Null on every other meal.
alter table meals add column if not exists label jsonb;
-- One portion of a recipe (ieat-app#3877): {count}. Null while the count is the default 1.
alter table meals add column if not exists portions jsonb;

-- The photo lives with the meal. user_id is on the row as well as reachable through the meal, so
-- a read is meal_id AND user_id with no join, and the cascade from users erases it even if a
-- meal were ever orphaned. Bytes as uploaded, the user's own copy (JPEG, up to 4032 px, a few MB; #4309);
-- no thumbnail column.
create table if not exists meal_photos (
  id         uuid primary key,
  meal_id    uuid not null references meals(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  position   integer not null,
  mime       text not null,
  bytes      bytea not null,
  created_at timestamptz not null default now(),
  unique (meal_id, position)
);
create index if not exists meal_photos_user_meal_idx on meal_photos(user_id, meal_id);
alter table meals add column if not exists photos integer not null default 0;
-- The JPEG quality the photos were sent with (ieat-app#3421). NULLABLE: a meal sent before the
-- coefficient existed has no value, which is exactly what the row must say.
alter table meals add column if not exists photo_compression double precision;
-- The longest edge, in px, the photos were resized to before they were sent (ieat-app#3421). NULLABLE for the same reason.
alter table meals add column if not exists photo_max_edge double precision;
alter table meals add column if not exists logged_zone text;

create table if not exists pendings (
  id         uuid primary key,
  user_id    uuid not null references users(id) on delete cascade,
  analysis   jsonb not null,
  date       text not null,
  expires_at timestamptz not null,
  captured_at timestamptz,
  held_client_id text
);

alter table pendings add column if not exists captured_at timestamptz;
alter table pendings add column if not exists held_client_id text;

-- Browser pairing codes, as SHA-256 hashes. Issue #209.
--
-- Same rule as tokens: the column is code_hash and there is no column holding the code itself, so
-- the nightly dump names accounts that were pairing and does not let its reader pair with them.
--
-- user_id is UNIQUE, which is what makes "one live code per account" a constraint rather than a
-- convention -- the replacement happens in putPairingCode, and this is what says so even if a
-- second write path is ever added. The cascade is what stops a code outliving its account.
-- (No backticks in this string: it is a template literal, and one would end it.)
create table if not exists pairing_codes (
  code_hash  text primary key,
  user_id    uuid not null unique references users(id) on delete cascade,
  expires_at timestamptz not null
);

-- Connected assistants (#1180, docs/mcp.md). Hashes only, like tokens, and in tables of their own:
-- an assistant's token opens nothing under /v1 and an app session opens nothing at /mcp.
-- client_id is the URL of the assistant's metadata document. spent_at marks a refresh token already exchanged; the row stays
-- until it expires so that its reuse can be told from a token that never existed.
create table if not exists mcp_codes (
  code_hash    text primary key,
  user_id      uuid not null references users(id) on delete cascade,
  client_id    text not null,
  client_name  text not null,
  redirect_uri text not null,
  challenge    text not null,
  expires_at   timestamptz not null
);
create index if not exists mcp_codes_user_idx on mcp_codes(user_id);
create table if not exists mcp_connections (
  id           uuid primary key,
  user_id      uuid not null references users(id) on delete cascade,
  client_id    text not null,
  client_name  text not null,
  created_at   timestamptz not null,
  last_used_at timestamptz not null
);
create index if not exists mcp_connections_user_idx on mcp_connections(user_id);
create table if not exists mcp_tokens (
  token_hash    text primary key,
  connection_id uuid not null references mcp_connections(id) on delete cascade,
  user_id       uuid not null references users(id) on delete cascade,
  kind          text not null check (kind in ('access', 'refresh')),
  expires_at    timestamptz not null,
  spent_at      timestamptz
);
create index if not exists mcp_tokens_connection_idx on mcp_tokens(connection_id);
create index if not exists mcp_tokens_user_idx on mcp_tokens(user_id);
-- A meal as it was before an assistant changed it, for a day. before is the whole meals row;
-- after_version is null when the change was a deletion, and only then are there photos.
create table if not exists mcp_undo (
  id            uuid primary key,
  connection_id uuid not null references mcp_connections(id) on delete cascade,
  user_id       uuid not null references users(id) on delete cascade,
  meal_id       uuid not null,
  before        jsonb not null,
  after_version integer,
  expires_at    timestamptz not null
);
create index if not exists mcp_undo_connection_idx on mcp_undo(connection_id);
create index if not exists mcp_undo_user_meal_idx on mcp_undo(user_id, meal_id);
create table if not exists mcp_undo_photos (
  undo_id  uuid not null references mcp_undo(id) on delete cascade,
  user_id  uuid not null references users(id) on delete cascade,
  position integer not null,
  mime     text not null,
  bytes    bytea not null,
  primary key (undo_id, position)
);
create index if not exists mcp_undo_photos_user_idx on mcp_undo_photos(user_id);

-- Email sign-in codes, as SHA-256 hashes (#569).
--
-- Same rule as tokens and pairing codes: code_hash is the column and there is no column holding
-- the digits, so the nightly dump names the addresses codes were sent to without letting its
-- reader spend one.
--
-- NO user_id AND NO REFERENCE TO ONE: a row names an address, and the account is what a spend
-- resolves to, so the table belongs to nobody and stays out of RLS_TABLES. Spent rows are kept —
-- used_at marks the verified, the burnt and the superseded — because putEmailCode counts the
-- hour's sends from them; deleting on supersede would let a resend loop mail one mailbox without
-- bound.
-- (No backticks in this string: it is a template literal, and one would end it.)
create table if not exists email_codes (
  id         uuid primary key,
  email      text not null,
  code_hash  text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempts   integer not null default 0,
  used_at    timestamptz
);
create index if not exists email_codes_email_idx on email_codes(email, created_at);

-- What a user's own edits say about their portions. One row per corrected item per edit, kept raw
-- rather than as a running ratio: the summary is a median, and a median cannot be updated in place
-- without keeping what it was computed from.
--
-- The median is NOT computed here. percentile_cont interpolates and the memory store does not, and
-- the number decides the grams the model answers with -- see portionPriorsFrom in store.ts.
-- (No backticks in this string: it is a template literal, and one would end it.)
create table if not exists portion_corrections (
  id           uuid primary key,
  user_id      uuid not null references users(id) on delete cascade,
  name_en      text not null,
  grams_before double precision not null,
  grams_after  double precision not null,
  created_at   timestamptz not null default now()
);
create index if not exists portion_corrections_user_name_idx on portion_corrections(user_id, name_en);

-- Saved meals (#907): a named composition the account bookmarked to log again. source_meal_id is
-- text with NO foreign key to meals on purpose: deleting the meal it came from must not touch it,
-- and it only exists so saving the same meal twice answers the row already there. The nutrient
-- columns are the server's snapshot at save time; verdicts are not stored — they are computed at
-- every re-log.
create table if not exists saved_meals (
  id             uuid primary key,
  user_id        uuid not null references users(id) on delete cascade,
  source_meal_id text not null,
  name           text not null,
  items          jsonb not null default '[]',
  kcal           double precision not null default 0,
  protein_g      double precision not null default 0,
  carbs_g        double precision not null default 0,
  fat_g          double precision not null default 0,
  satfat_g       double precision not null default 0,
  fiber_g        double precision not null default 0,
  sugar_g        double precision not null default 0,
  sodium_mg      double precision not null default 0,
  created_at     timestamptz not null default now(),
  unique (user_id, source_meal_id)
);
create index if not exists saved_meals_user_idx on saved_meals(user_id, created_at desc);

create table if not exists analyses (
  id      bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  date    text not null,
  -- 'photo' | 'text'. 'clip' rows predate the App Clip's removal. The per-user cap counts photos only; the day's metrics count all.
  scope   text not null default 'photo'
);
create index if not exists analyses_date_idx on analyses(date);
create index if not exists analyses_user_date_idx on analyses(user_id, date, scope);
-- What the provider said the calls behind an analysis cost, summed (#484): null until one is
-- priced. unpriced_calls counts the calls that ended without a price, which makes the sum a floor.
alter table analyses add column if not exists cost_usd double precision;
alter table analyses add column if not exists unpriced_calls integer not null default 0;
-- How long the turn took, written once when it settles: receipt-to-call in ms_queue, call to
-- the first streamed item in ms_first_item (null on the JSON path, which never sees one), call to
-- answer in ms_total. Old rows keep nulls — they predate the clock, not report zero.
alter table analyses add column if not exists ms_queue integer;
alter table analyses add column if not exists ms_first_item integer;
alter table analyses add column if not exists ms_total integer;
-- analyses.sample is retired (ieat-app#2364): nothing reads it any more.
-- The food-catalog grounding step's own ms (#602), measured inside the same settle write — null on
-- rows that predate it or turned at a path with nothing to ground.
alter table analyses add column if not exists ms_ground integer;

-- ONE ROW PER PROVIDER CALL — the call's metrics, never its content (#602). No prompt text, no
-- image bytes, no reply: images/image_bytes are a count and a sum. analysis_id is the analysis
-- that paid for the call, nullable for a call nobody was charged for, and it OUTLIVES the analysis
-- on refund: undoAnalysis deletes the row it points at, and on delete set null keeps the call —
-- it happened whether or not it stayed billed. model_served/provider/generation_id/token counts
-- are null on a call that ended without a response; status says how it ended (ok, http_<n>,
-- timeout, aborted, unused, error, schema_retry, parse_error, truncated).
create table if not exists llm_calls (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  analysis_id    bigint references analyses(id) on delete set null,
  kind           text not null,
  model_requested text not null,
  model_served   text,
  provider       text,
  prompt_tokens  integer,
  completion_tokens integer,
  reasoning_tokens integer,
  cost_usd       double precision,
  ms_first_byte  integer,
  ms_first_item  integer,
  ms_total       integer not null,
  status         text not null,
  attempt        integer not null default 0,
  fallback_used  boolean not null default false,
  generation_id  text,
  images         integer not null default 0,
  image_bytes    bigint not null default 0,
  error_body     text,
  created_at     timestamptz not null default now()
);
-- The provider's own words on a call it refused (#3435) — the "out of credit" inside a 402.
-- Nullable by design: an answered call, and a failure that never reached the wire, has no body.
alter table llm_calls add column if not exists error_body text;
create index if not exists llm_calls_analysis_idx on llm_calls(analysis_id);
create index if not exists llm_calls_created_idx on llm_calls(created_at);
create index if not exists llm_calls_user_idx on llm_calls(user_id, id);

-- The recognizer's own answer, per analysis (ieat-app#3422): llm_calls is metrics and never
-- content; this row IS the content. raw is the model's output before schema parsing and catalog
-- matching; items/kcal are the PREPARED analysis (post-matching, pre-edit) so the review view
-- never re-parses. The links follow the calls' rules: analysis_id is set null on a refund rather
-- than losing the row, and meal_id is written by attachRecognitionMeal when the turn's meal
-- lands — null on a read the gates refused (not-food, an unreadable label, an empty estimate),
-- which is exactly the answer a review of "where was the model wrong" is after.
create table if not exists recognitions (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  analysis_id    bigint references analyses(id) on delete set null,
  meal_id        uuid references meals(id) on delete set null,
  model          text,
  prompt_key     text not null,
  prompt_version integer,
  raw            text,
  items          jsonb not null default '[]',
  kcal           double precision,
  created_at     timestamptz not null default now()
);
-- ONE ROW PER ANALYSIS: a queued-job retry re-reads under the charge it kept, and its second
-- answer replaces the first — the newest resolved read is the one the meal was made from. A plain
-- index under this name shipped first; replacing it LOOSENS nothing the previous build needed.
drop index if exists recognitions_analysis_idx;
create unique index if not exists recognitions_analysis_idx on recognitions(analysis_id);
create index if not exists recognitions_meal_idx on recognitions(meal_id);
create index if not exists recognitions_created_idx on recognitions(created_at);
create index if not exists recognitions_model_idx on recognitions(model);

-- A billed turn, claimed by the client's id for it before anything runs (#708). The primary key IS
-- the idempotency: a phone that lost an answer re-sends the id, and the second insert does nothing.
-- outcome is what the turn answered, kept for a replay and nulled after a day by
-- forgetTurnOutcomes; the claim itself stays, so a late replay is an unknown and never a rerun.
create table if not exists turns (
  user_id    uuid not null references users(id) on delete cascade,
  client_id  text not null,
  outcome    jsonb,
  claimed_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
create index if not exists turns_claimed_idx on turns(claimed_at) where outcome is not null;

-- A queued request that outlives the process that accepted it (#414). pg-boss owns it: one row in
-- pgboss.job per job, on a queue named "<kind>-v<requestVersion>" so a build claims only what it can
-- run. Everything the job SHOWS (step, items, owner, meal id, removed, pushed) lives in its data,
-- written by the raw statements below because pg-boss's own update() only edits queued jobs.
-- job_rows is the one place that reads that shape back. pgboss has no row-level security: every
-- read and write here names data->>'userId' itself. The outcome stays in turns.
-- The hand-rolled table the queue used before pg-boss. Kept while a rolling deploy could still
-- run a replica that reads it; every live replica is a pg-boss build now, so the contract step
-- drops it. if exists, because a host that already dropped it by hand must still migrate clean.
drop table if exists jobs;
create index if not exists eait_job_key on pgboss.job ((data->>'userId'), (data->>'clientId'));
-- Dropped and rebuilt, not replaced: create or replace cannot change a column's type, and the
-- whole schema runs as one statement batch, so readers never see it missing.
drop view if exists job_rows;
create view job_rows as
select j.id as boss_id,
       (j.data->>'userId')::uuid as user_id,
       j.data->>'clientId' as client_id,
       j.data->>'kind' as kind,
       (j.data->>'requestVersion')::smallint as request_version,
       j.data->'request' as request,
       case when j.state in ('created', 'retry') then 'queued' when j.state = 'active' then 'running' else 'settled' end as state,
       case when j.started_on is null then 0 else j.retry_count + 1 end as attempts,
       (j.data->>'step')::smallint as step,
       coalesce(j.data->'items', '[]') as items,
       case when j.state = 'active' then j.data->>'owner' end as lease_owner,
       case when j.state = 'active' then coalesce(j.heartbeat_on, j.started_on) + make_interval(secs => coalesce(j.heartbeat_seconds, j.expire_seconds)) end as lease_until,
       (j.data->>'mealId')::uuid as meal_id,
       j.data->>'analysisId' as analysis_id,
       (j.data->>'removedAt')::timestamptz as removed_at,
       (j.data->>'followedUntil')::timestamptz as followed_until,
       (j.data->>'pushedAt')::timestamptz as pushed_at,
       j.created_on as created_at,
       coalesce((j.data->>'updatedAt')::timestamptz, j.created_on) as updated_at
  from pgboss.job j
 where j.data ? 'userId' and j.data ? 'clientId';
-- No foreign key reaches pgboss.job, so a deleted user's jobs go with the user here.
create or replace function eait_forget_user_jobs() returns trigger language plpgsql as $$
begin
  delete from pgboss.job where data->>'userId' = old.id::text;
  return old;
end $$;
drop trigger if exists users_forget_jobs on users;
create trigger users_forget_jobs after delete on users for each row execute function eait_forget_user_jobs();

-- A queued photo's bytes are stored at enqueue, before any meal exists: meal_id null, client_id
-- naming the job. The meal adopts them when it is logged. Only ever expands what the old version reads.
alter table meal_photos alter column meal_id drop not null;
alter table meal_photos add column if not exists client_id text;
-- Guarded rather than dropped-and-readded: a constraint recreated NOT VALID on every boot never
-- finishes validating. Added unvalidated so an old replica's writes could not hit a check it
-- shipped before, then validated once — nothing writes a row that misses it, so the scan finds
-- none and a later boot's convalidated check skips it whole.
do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'meal_photos_owner_check') then
    alter table meal_photos add constraint meal_photos_owner_check
      check (meal_id is not null or client_id is not null) not valid;
  end if;
  if exists (select 1 from pg_constraint where conname = 'meal_photos_owner_check' and not convalidated) then
    alter table meal_photos validate constraint meal_photos_owner_check;
  end if;
end $do$;
create index if not exists meal_photos_user_client_idx on meal_photos(user_id, client_id) where meal_id is null;
create unique index if not exists meal_photos_unadopted_idx on meal_photos(user_id, client_id, position) where meal_id is null;

-- The admin-edited onboarding copy. ONE row, pinned to id = 1.
--
-- A single row rather than a version history: the app fetches "what is live", and the thing an
-- admin needs to undo a bad edit is the previous JSON, which is what the version number in the
-- payload is for. Keeping every revision here would be a second product.
--
-- The JSON is a map from language to revision (#358) and was a bare revision before it. No column
-- and no migration: a row written by the older code is read as ENGLISH, which is what it was, and
-- every other language falls back to the copy the binary ships with. See usableContentFor.
create table if not exists onboarding_content (
  id         integer primary key check (id = 1),
  version    integer not null,
  content    jsonb not null,
  updated_at timestamptz not null default now()
);

-- The onboarding funnel.
--
-- The id column is the CLIENT's event id and the primary key, which is what makes a retried batch
-- a no-op rather than a doubled count. Nothing in here is an answer to a health question -- see the
-- note on OnboardingEvent; the value column carries enumerated choices only, and the numeric
-- screens send none. (No backticks in this string: it is a template literal, and one would end it.)
create table if not exists onboarding_events (
  id              text primary key,
  user_id         uuid not null references users(id) on delete cascade,
  session_id      text not null,
  place           text not null,
  action          text not null,
  content_version integer not null,
  ms              integer,
  field           text,
  value           text,
  at              timestamptz not null,
  received_at     timestamptz not null default now()
);
-- What the server stamped at record time (ieat-app#3196): the request's binary, the account's
-- language and country, the arm it held. Null on rows from before, and wherever nothing was known.
alter table onboarding_events
  add column if not exists surface       text,
  add column if not exists brand         text,
  add column if not exists app_version   text,
  add column if not exists build         text,
  add column if not exists ota_update_id text,
  add column if not exists channel       text,
  add column if not exists lang          text,
  add column if not exists country       text,
  add column if not exists experiment_id text,
  add column if not exists arm           text,
  add column if not exists template      text,
-- The offering the paywall drew when the step happened (ieat-app#3401): client-reported like
-- template, because only the device knows what RevenueCat handed it. Null on rows from before.
  add column if not exists paywall_offering text;
create index if not exists onboarding_events_received_idx on onboarding_events(received_at);
create index if not exists onboarding_events_session_idx on onboarding_events(session_id);
create index if not exists onboarding_events_user_idx on onboarding_events(user_id);

-- Onboarding experiments (ieat-app#2669).
--
-- The EXPERIMENT belongs to nobody — it is the admin's definition of an A/B, like the
-- onboarding_content row beside it, so it carries no user_id and stays out of RLS_TABLES. One row
-- per experiment: rules is the targeting (countries, a local-hours window, surfaces), variants
-- the arms, control included — each a whole OnboardingContent revision whose version is its id,
-- drawn from the same counter putOnboardingContent uses. Status is draft|running|stopped and only
-- start/stop may move it once running, because a running variant is frozen: one version never
-- holds two sets of words. created_by is an admin's user id recorded for the audit, not a scope.
create table if not exists onboarding_experiments (
  id          text primary key,
  lang        text not null,
  status      text not null check (status in ('draft', 'running', 'stopped')),
  rules       jsonb not null,
  variants    jsonb not null,
  created_by  uuid not null,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  stopped_at  timestamptz,
  revision    integer not null default 1
);
alter table onboarding_experiments add column if not exists revision integer not null default 1;
-- One running experiment per language, enforced by the INDEX, not by a read: two starts on two
-- connections both pass a not-exists check under read committed. Starts for one language serialise
-- on an advisory lock so the loser answers false off the guard; this index is the backstop that
-- keeps the invariant even off that path.
create unique index if not exists onboarding_experiments_one_running
  on onboarding_experiments(lang) where status = 'running';

-- The ASSIGNMENT is one user's: the first variant they were eligible for, kept and never
-- recomputed — the targeting inputs drift (local hour, region, a language switch), so a row is
-- stored rather than a hash re-derived. variant_id is the variant's content version, the same
-- number onboarding_events.content_version carries, which is what makes "assigned vs actually
-- served" a comparison. In RLS_TABLES and erased with the account, like the funnel itself.
create table if not exists onboarding_assignments (
  user_id       uuid not null references users(id) on delete cascade,
  experiment_id text not null references onboarding_experiments(id),
  variant_id    integer not null,
  assigned_at   timestamptz not null default now(),
  primary key (user_id, experiment_id)
);
create index if not exists onboarding_assignments_experiment_idx on onboarding_assignments(experiment_id);

-- What GET /v1/onboarding served one account (ieat-app#3194): the content version, the language,
-- the surface and each slot's template key and version. A repeat of the account's LATEST row moves
-- last_served_at; anything else is a new row, so A, B, A reads as three. In RLS_TABLES, erased with the account.
create table if not exists onboarding_served (
  user_id         uuid not null references users(id) on delete cascade,
  content_version integer not null,
  lang            text not null,
  surface         text not null,
  screens         jsonb not null default '{}'::jsonb,
  served_at       timestamptz not null default now(),
  last_served_at  timestamptz not null default now(),
  id              bigint generated always as identity primary key
);
-- The experiment and arm that serving WAS (ieat-app#3401), as the GET answered it — stored so later
-- events name the same assignment instead of re-deriving one from a possibly-finished experiment.
alter table onboarding_served
  add column if not exists experiment_id text,
  add column if not exists arm           text;
create index if not exists onboarding_served_user_idx on onboarding_served(user_id, served_at);

-- Onboarding screen templates (ieat-app#3167): global content like onboarding_content, so no
-- user_id and not in RLS_TABLES. Append-only per key — the primary key is what makes a concurrent
-- second put of the same version lose rather than overwrite. Assets are content-addressed.
create table if not exists screen_templates (
  key        text not null,
  version    integer not null,
  renderer   integer not null,
  blocks     jsonb not null,
  strings    jsonb not null,
  note       text,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (key, version)
);
create table if not exists template_assets (
  sha256     text primary key,
  mime       text not null,
  bytes      bytea not null,
  created_at timestamptz not null default now()
);

-- The thread. One row per line of the conversation, in the order it happened. meal_id is a
-- reference, not a copy: the card is read from meals on request, so it always shows the meal as
-- it is now, and goes null (not missing) if the meal ever goes. Erased with the user — it holds
-- what a person typed at the assistant, including the medical free text.
create table if not exists chat_messages (
  seq     bigserial primary key,
  id      uuid not null unique,
  user_id uuid not null references users(id) on delete cascade,
  ts      timestamptz not null default now(),
  role    text not null,
  kind    text not null,
  text    text,
  -- No foreign key on purpose: the id must outlive the meal (a card whose meal is gone still names
  -- what it was), and the memory store keeps it too. getMeals simply omits an id that is gone.
  meal_id uuid,
  event   text,
  -- The phone's id for a turn, on a user text line: how it tells its own bubble from a repeat.
  client_id text,
  -- On a proposal's user line: the proposal's id, which is the meal's id once confirmed.
  pending_id uuid
);
alter table chat_messages drop constraint if exists chat_messages_meal_id_fkey;
drop index if exists chat_messages_meal_idx;
alter table chat_messages add column if not exists client_id text;
alter table chat_messages add column if not exists pending_id uuid;
alter table chat_messages add column if not exists speaker text;
-- How a turn was produced (#486): the router's intent on the words it read, the model on the words
-- a model wrote. Nullable and never backfilled: a line from before this has no honest answer.
alter table chat_messages add column if not exists intent text;
alter table chat_messages add column if not exists model text;
-- The analysis that paid for the turn this line opened (#525). No foreign key, on purpose, like
-- meal_id: if that row goes the line keeps naming it, and the admin reads "analysis gone" rather
-- than a turn that cost nothing.
alter table chat_messages add column if not exists analysis_id bigint;
-- The line a reply quotes. No foreign key: the quoted line may be deleted, and the reply then reads
-- as a plain one.
alter table chat_messages add column if not exists reply_to uuid;
create index if not exists chat_messages_user_seq_idx on chat_messages(user_id, seq desc);

-- A typed message accepted before access: the user's line is already in chat_messages,
-- and this row is the server's promise to answer it once the account has access. line_seq is that
-- line; answer_seqs are bigserial positions consumed in the same write, so the answer is later
-- inserted under its own message without a second ordering column. captured_at is when the phone
-- says the words were typed; the release, not the hold, decides whether a model ever reads them.
create table if not exists held_messages (
  user_id      uuid not null references users(id) on delete cascade,
  client_id    text not null,
  text         text not null,
  focus_meal_id uuid,
  focus_note   boolean not null default false,
  captured_at  timestamptz,
  timezone     text,
  line_seq     bigint not null,
  answer_seqs  bigint[] not null,
  state        text not null check (state in ('held','released','answered','failed','removed')),
  created_at   timestamptz not null default now(),
  released_at  timestamptz,
  settled_at   timestamptz,
  primary key (user_id, client_id),
  check (cardinality(answer_seqs) = ${HELD_ANSWER_SEQ_RESERVE})
);
create index if not exists held_messages_active_idx on held_messages(user_id, line_seq)
  where state in ('held','released');
--- Terminal rows outlive the backlog: a failed line must still find its state by the thread line it
--- belongs to, without scanning every held message the account ever wrote.
create index if not exists held_messages_line_idx on held_messages(user_id, line_seq);

-- Push tokens. ONE ROW PER DEVICE, keyed on the token itself rather than on (user, token).
--
-- That is what an Expo push token is: an installation. Keying on the pair would let the same phone
-- hold rows for two accounts, and the evening sweep would then push one person's day to the lock
-- screen of somebody who had signed out of it. The upsert MOVES the row instead.
--
-- Cascades with the user, like everything else that names a device. A token this server keeps is a
-- message it will try to send.
create table if not exists push_tokens (
  token      text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  platform   text not null,
  app        text not null default 'eait',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table push_tokens add column if not exists app text not null default 'eait';
create index if not exists push_tokens_user_idx on push_tokens(user_id);

-- A zone from before users.timezone_by, on an account with a phone, is the phone's (calodex_app#4899):
-- without this the first browser visit would replace it. Every boot, for what the previous build wrote meanwhile.
update users u set timezone_by = 'app'
 where u.timezone_by is null and u.timezone is not null
   and exists (select 1 from push_tokens t where t.user_id = u.id and t.platform in ('ios', 'android'));

-- The admin-edited notification copy. ONE row, pinned to id = 1, exactly like onboarding_content.
-- Its own table rather than a field on that one: two admin screens, and a save of either must not
-- be able to overwrite the other's work.
create table if not exists notification_copy (
  id         integer primary key check (id = 1),
  copy       jsonb not null,
  updated_at timestamptz not null default now()
);

-- The example meal table (#4021): ONE row, id = 1, like notification_copy — the instance's
-- meals per country, nobody's data, so no user_id and no RLS. Stored whole, as validated.
create table if not exists onboarding_examples (
  id         integer primary key check (id = 1),
  examples   jsonb not null,
  updated_at timestamptz not null default now()
);
-- The save is guarded on it: update … where version = the one the admin read.
alter table onboarding_examples add column if not exists version integer not null default 0;

-- Push copy as reviewed, per-language templates (ieat-app#1758). Rows belong to nobody — the
-- instance's words, like notification_copy — so no user_id and no RLS. The primary key is the
-- identity, and the checks are the two enums the code also declares.
create table if not exists push_templates (
  key         text not null,
  lang        text not null check (lang in ('en','fr','de','it','es','vi','id','ru')),
  variant     text not null,
  title       text not null,
  body        text not null,
  status      text not null check (status in ('draft','reviewed')),
  reviewed_by text,
  reviewed_at timestamptz,
  updated_at  timestamptz not null default now(),
  primary key (key, lang, variant)
);

-- The create-table check above lists only the first eight; widen it to all of LANGS
-- (ieat-app#2206). Guarded on the definition so a normal boot takes no ACCESS EXCLUSIVE lock: it
-- widens unless the stored definition already names EVERY code in LANGS. pg prints each literal as
-- 'xx'::text, and the guard matches that whole quoted form — a bare '%te%' matches '::text' itself
-- and never widened anything (calodex#842). A new language needs only its entry in LANGS. It never
-- narrows: removing a code from LANGS needs a row migration first, or the add below fails the boot.
do $do$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'push_templates'::regclass and conname = 'push_templates_lang_check')
     or exists (select 1 from pg_constraint where conrelid = 'push_templates'::regclass and conname = 'push_templates_lang_check'
                and not (pg_get_constraintdef(oid) like all (array[${LANGS.map((l) => `'%''${l}''::text%'`).join(",")}]))) then
    alter table push_templates drop constraint if exists push_templates_lang_check;
    alter table push_templates add constraint push_templates_lang_check
      check (lang in (${LANGS.map((l) => `'${l}'`).join(",")}));
  end if;
end
$do$;

-- The system prompts, when an admin has overridden one. APPEND-ONLY.
--
-- (key, version) rather than one row per key, and that is the difference from the two tables
-- above. Onboarding copy and notification copy are pinned to id = 1 because an admin undoing a bad
-- edit needs the previous JSON and the payload carries it. A prompt carries nothing: an edit to it
-- changes what the model was asked, on every analysis after it, with no trace in the analysis rows.
-- So nothing is ever overwritten here, getPrompts reads the newest version per key, and the
-- history is what answers "what were we sending in August".
--
-- NO user_id, AND THAT IS THE SCHEMA SAYING SO. A prompt is not a user's data — it is the
-- instruction this server sends on behalf of every account, written by the admin role and read by
-- the LLM transport. The per-user scoping rule protects queries that could be widened past one
-- account; there is no account here to widen past. A per-user prompt would need this column and
-- would be a different feature.
--
-- THE KEY LIST IS WRITTEN OUT BY HAND, and it is meant to be. Generated from PROMPT_KEYS it
-- could never disagree with the code, and so could never catch the thing it is here to catch: a
-- seventh prompt added to the code and never given a home here, whose first admin save fails in
-- production. prompt.schema.test.ts compares the two lists and fails naming the key; the store
-- contract suite proves the same against a real database.
create table if not exists llm_prompts (
  key        text not null,
  version    integer not null,
  text       text not null,
  source     text not null default 'shipped',
  updated_at timestamptz not null default now(),
  primary key (key, version)
);
-- WHO WROTE THE REVISION, and the column the sync turns on. Every store comes up holding the
-- shipped text, so rows win everywhere -- and without this, a prompt edited in llm/prompt.ts could
-- never reach an instance that had already booted, because nothing could tell a row the shipper
-- wrote from a row a person wrote. Defaulted to 'shipped' for a host that predates the column: the
-- only rows it can have are ones postgresStore wrote itself.
alter table llm_prompts add column if not exists source text not null default 'shipped';
alter table llm_prompts drop constraint if exists llm_prompts_source_check;
alter table llm_prompts add constraint llm_prompts_source_check
  check (source in ('shipped', 'admin'));
-- THE KEY LIST IS A NAMED CONSTRAINT, DROPPED AND RE-ADDED ON EVERY MIGRATE, and not an inline
-- check in the statement above. create table if not exists skips the WHOLE statement on a host
-- that already has the table, so an inline list would reach a fresh database and never an existing
-- one -- and the anonymous constraint left over from the first deploy would go on refusing the new
-- key while the code sent it. Re-adding it here is idempotent, and a row that violates a narrowed
-- list fails the migration loudly rather than being discovered by an admin's save.
alter table llm_prompts drop constraint if exists llm_prompts_key_check;
-- The glance's rows go WITH the retirement: leaving them would fail the re-added check.
delete from llm_prompts where key = 'glance';
alter table llm_prompts add constraint llm_prompts_key_check
  check (key in ('analysis', 'route', 'text_meal', 'text_correction', 'coach', 'analysis_lean'));

-- THE ADMIN SWITCHES (#563). Append-only: the current value is the newest row per key and every
-- earlier row is the audit trail of who flipped what and when. GLOBAL, for llm_prompts's reasons
-- (no user_id, not in RLS_TABLES). The key list is written out by hand and compared with
-- SWITCH_KEYS by switches.schema.test.ts. A key with no row reads its SWITCH_DEFAULT.
create table if not exists admin_switches (
  id      bigserial primary key,
  key     text not null,
  enabled boolean not null,
  set_by  uuid not null,
  set_at  timestamptz not null default now()
);
alter table admin_switches drop constraint if exists admin_switches_key_check;
alter table admin_switches add constraint admin_switches_key_check
  check (key in ('grounding.photo', 'grounding.text', 'prompt.photo-lean', 'onboarding.experiments',
    'paywall.exit-offer.ios', 'paywall.exit-offer.web', 'voice.input', 'paywall.promo.newyear',
    'mcp.server'));

-- THE ADMIN VALUES (ieat-app#3421): the numeric counterpart of admin_switches — a coefficient is
-- not a switch, and a boolean row cannot hold one. Append-only and GLOBAL for the same reasons:
-- the current value is the newest row per key, every earlier row the audit trail. The key list is
-- written out by hand and compared with VALUE_KEYS by values.schema.test.ts. A key with no row
-- reads its compiled default (PHOTO_COMPRESSION_DEFAULT for photo.compression).
create table if not exists admin_values (
  id      bigserial primary key,
  key     text not null,
  value   double precision not null,
  set_by  uuid not null,
  set_at  timestamptz not null default now()
);
alter table admin_values drop constraint if exists admin_values_key_check;
alter table admin_values add constraint admin_values_key_check
  check (key in ('photo.compression', 'photo.max_edge_px'));

-- Daily health aggregates read off the user's phone. The workout list beside them is
-- health_workouts below — the one sample-shaped exception. Never a per-second series: a
-- heart-rate stream would be a large pile of special-category data whose only property is risk.
--
-- Primary key is (user_id, date), which is what makes a re-sent day a correction rather than a
-- duplicate. The app re-reads a rolling window every sync because health data arrives late -- a
-- scale that syncs hours after the weigh-in, sleep written the next morning, a watch backfilling.
--
-- The metric columns are GENERATED from HEALTH_FIELDS rather than listed here. A hand-written list
-- is a second source of truth that drifts the first time somebody adds a metric and edits only one
-- of the two places -- and the failure is a column the app sends and the database silently has no
-- home for. The generated "add column if not exists" lines are the migration for exactly that case:
-- a host deployed before a metric existed gains it on the next boot.
-- (No backticks in this string: it is a template literal, and one would end it.)
create table if not exists health_days (
  user_id    uuid not null references users(id) on delete cascade,
  date       text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);
${HEALTH_COLUMN_DDL}
create index if not exists health_days_user_date_idx on health_days(user_id, date);


-- Whether this day's workout count came from its authoritative list. False for rows written by
-- an older build or before workouts were read at all; true stays true over an empty list, which is
-- the only representation of "the phone read this day and there were none".
alter table health_days add column if not exists workouts_synced boolean not null default false;

-- Apple Health workouts (#910): the one sample-shaped list this product keeps. Keyed on the
-- account plus Health's own UUID because two accounts on one phone can see the same row. The date
-- column is the server-zone day the workout STARTS in, repeated rather than a foreign key so a
-- workout-only sync can create the sparse count row beside it in one transaction. Its calories are
-- never added: active_kcal already contains them.
create table if not exists health_workouts (
  user_id       uuid not null references users(id) on delete cascade,
  id            uuid not null,
  date          text not null,
  kind          integer not null,
  start_at      timestamptz not null,
  end_at        timestamptz not null,
  kcal          double precision,
  active_energy boolean not null,
  primary key (user_id, id)
);
create index if not exists health_workouts_user_date_idx on health_workouts(user_id, date);

-- The weigh-in log (S7): one typed weight per account per day.
--
-- health_days.weight_kg is the IMPORTED half of the same log — this table is the manual one, a
-- row written by PATCH /v1/profile's weight, and the merged read (engine/weights.ts) draws the
-- Progress chart and resolves the goal bar's start. One row per (user_id, date): a same-day
-- correction is the new value of that day, not a second one, so the upsert replaces in place and
-- updated_at records when the word was last given rather than when the day is.
create table if not exists weights (
  user_id    uuid not null references users(id) on delete cascade,
  date       text not null,
  kg         double precision not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

-- Milestones (ieat-app#1395). When a meal was LOGGED, apart from ts, when it was eaten: Time
-- Traveler and Gremlin read this. Nullable with a default — a row from before the column has no
-- logged-at, and reads as its own ts rather than as "logged on the day of the migration".
alter table meals add column if not exists created_at timestamptz;
alter table meals add column if not exists version integer not null default 0;
alter table meals alter column created_at set default now();

create table if not exists milestones (
  user_id   uuid not null references users(id) on delete cascade,
  badge_id  text not null,
  earned_at timestamptz not null default now(),
  seen_at   timestamptz,
  primary key (user_id, badge_id)
);

-- ── S8: sign-up consent ──────────────────────────────────────────────────────────────────────
-- The sign-up screen's two boxes, stored as the dates they were ticked — EU consent needs the
-- date, so they are timestamps and null is "never given". On the users row so deleting the
-- account takes them with it. Deliberately absent from PROFILE_COLUMNS: consent is not a plan
-- input, and a PATCH must not be able to write it -- recordConsent is the only writer.
alter table users add column if not exists terms_accepted_at timestamptz;
alter table users add column if not exists marketing_consent_at timestamptz;
-- The "tips and offers" PUSH opt-in (Apple 4.5.4), set from the in-app toggle only. Not the sign-up
-- box above: a different consent. Null = off, the default.
alter table users add column if not exists push_offers_at timestamptz;
-- The account-wide notifications opt-out, set from the in-app switch only. Null = pushes allowed.
alter table users add column if not exists push_off_at timestamptz;
-- Per-meal reminder switches and times (#902): {breakfast:{on,time},lunch,dinner}. Null = never chosen.
alter table users add column if not exists meal_reminders jsonb;

-- ── The food catalog ─────────────────────────────────────────────────────────────────────────
--
-- Reference data, not user data: no user_id, no RLS, and the methods over them are 'unscoped' in
-- SCOPE -- the same standing onboarding_content already has.
--
-- food_ref is the GENERIC table: whole foods and staples, one row per (source, the source's own
-- code). source is written out as a check constraint, drop-and-add like llm_prompts_key_check,
-- for the same reason: the enum is where a reviewer sees which licences are in the database, and
-- 'fcdb' is in it before its first row because Switzerland's table wants written permission for
-- commercial use. 'curated' is the placeholder for a hand-maintained (restaurant) list; 'recipe'
-- is fooddb's computed-dish layer — a row's licence is its ingredients' most restrictive, carried
-- per row in attribution, so no single licence id names the source.
--
-- The eight macro columns are the app's own nutrient list — a catalog row can become a meal item
-- without a unit conversion — and all nullable: sources differ wildly in completeness and a
-- missing figure is missing, never zero. nutrients keeps the source's WHOLE vector keyed by its
-- own code (BLS's 138 components, USDA's numbered list), so nothing a source measured is thrown
-- away; portions is the FNDDS "1 slice"/"1 cup" weight table, empty elsewhere.
create table if not exists food_ref (
  id                   text primary key,
  source               text not null,
  name                 text not null,
  name_de              text,
  name_en              text,
  names                jsonb not null default '{}',
  category             text,
  kcal_per_100g        double precision,
  protein_g_per_100g   double precision,
  carbs_g_per_100g     double precision,
  fat_g_per_100g       double precision,
  satfat_g_per_100g    double precision,
  fiber_g_per_100g     double precision,
  sugar_g_per_100g     double precision,
  sodium_mg_per_100g   double precision,
  nutrients            jsonb not null default '{}',
  portions             jsonb not null default '[]',
  source_url           text,
  attribution          jsonb not null default '[]',
  updated_at           timestamptz not null default now()
);
-- attribution predates the rows on any database booted before #562; the alter, not the create,
-- is what reaches them. The texts are the export line's own attribution[].text, verbatim.
alter table food_ref add column if not exists attribution jsonb not null default '[]';
alter table food_ref drop constraint if exists food_ref_source_check;
alter table food_ref add constraint food_ref_source_check
  check (source in ('bls', 'ciqual', 'cofid', 'fineli', 'frida', 'fcdb', 'matvaretabellen', 'usda-foundation', 'usda-sr', 'usda-fndds', 'recipe', 'curated'));
-- The search is a substring match plus a per-word word-start match over the three name columns
-- (calodex#1419), no index can serve it, and the table is single-digit thousands of rows: a scan
-- is the right plan here.

-- off_product is the BARCODED table: packaged products, keyed on the barcode itself (GTIN digits)
-- because the scan, the dump ingest and the label-OCR write-back all address the same row that
-- way. source distinguishes 'off' (Open Food Facts -- dump or read-through, ODbL, the UI owes it
-- the "Contains data from Open Food Facts" attribution in FOOD_ATTRIBUTION) from 'label-ocr' (a
-- phone's read of the actual label, written back so the next scan of the same barcode is a hit)
-- and from fooddb's CORE sources a barcode can still resolve to ('usda-branded' and the national
-- tables in PRODUCT_SOURCES) — the row names the source the licence belongs to.
-- Everything but the barcode is nullable by design: a real OFF row is often a name and seven
-- label fields.
create table if not exists off_product (
  barcode              text primary key,
  source               text not null,
  name                 text not null default '',
  brand                text,
  serving_g            double precision,
  package_g            double precision,
  kcal_per_100g        double precision,
  protein_g_per_100g   double precision,
  carbs_g_per_100g     double precision,
  fat_g_per_100g       double precision,
  satfat_g_per_100g    double precision,
  fiber_g_per_100g     double precision,
  sugar_g_per_100g     double precision,
  sodium_mg_per_100g   double precision,
  nutriscore           text,
  nova_group           smallint,
  ingredients          text,
  image_url            text,
  data                 jsonb not null default '{}',
  updated_at           timestamptz not null default now()
);
alter table off_product drop constraint if exists off_product_source_check;
alter table off_product add constraint off_product_source_check
  check (source in (${PRODUCT_SOURCES.map((s) => `'${s}'`).join(", ")}));
${RLS_DDL}
`;

/**
 * The mailing list is retired (#113): the landing that posted to it is gone and the production
 * table was erased after a verified backup. `if exists`, because a host that already dropped it
 * by hand — or never had it — must still migrate clean. Separate from SCHEMA rather than edited
 * out of it, so the DROP reaches a database that has the table.
 */
const DROP_SUBSCRIBERS = `
drop table if exists subscribers;
`;

/** Row shapes as Postgres hands them back. Numbers are coerced at the boundary, once. */
type UserRow = Record<string, unknown>;
type MealRow = Record<string, unknown>;

/** The meal a recognition made, as it stands NOW — `items` is the DETAIL read's; the list stays light (ieat-app#3422). */
const recognitionMeal = (r: Record<string, unknown>, items: boolean) =>
  r.meal_id === null ? null : {
    date: String(r.meal_date),
    kcal: Number(r.meal_kcal),
    corrected: r.meal_corrected === true,
    ...(items ? { items: json<MealItem[]>(r.meal_items, []) } : {}),
    photos: num(r.meal_photos),
  };

const toRecognition = (r: Record<string, unknown>): AdminRecognitionListRow => ({
  id: String(r.id),
  userId: String(r.user_id),
  analysisId: r.analysis_id === null ? null : String(r.analysis_id),
  mealId: (r.meal_id ?? null) as string | null,
  model: (r.model ?? null) as string | null,
  promptKey: String(r.prompt_key),
  promptVersion: r.prompt_version === null ? null : num(r.prompt_version),
  kcal: r.kcal === null ? null : Number(r.kcal),
  createdAt: new Date(r.created_at as string).toISOString(),
  meal: recognitionMeal(r, false),
});

/** One `llm_prompts` row. `updated_at` is an ISO string on both stores, so the two can be compared. */
const toPromptRevision = (r: Record<string, unknown>): PromptRevision => ({
  key: String(r.key),
  version: Number(r.version),
  text: String(r.text),
  source: (r.source === "admin" ? "admin" : "shipped"),
  updated_at: new Date(r.updated_at as string).toISOString(),
});

const toScreenTemplate = (r: Record<string, unknown>): ScreenTemplateRecord => ({
  key: String(r.key),
  version: num(r.version),
  renderer: num(r.renderer),
  blocks: json<ScreenTemplateRecord["blocks"]>(r.blocks, []),
  strings: json<ScreenTemplateRecord["strings"]>(r.strings, {}),
  ...(r.note == null ? {} : { note: String(r.note) }),
  created_by: String(r.created_by),
  created_at: new Date(r.created_at as string).toISOString(),
});

const toOnboardingExperiment = (r: Record<string, unknown>): OnboardingExperiment => ({
  revision: num(r.revision),
  id: String(r.id),
  lang: String(r.lang) as Lang,
  status: String(r.status) as OnboardingExperiment["status"],
  rules: json<OnboardingExperimentRules>(r.rules, {}),
  variants: json<OnboardingVariant[]>(r.variants, []),
  created_by: String(r.created_by),
  created_at: new Date(r.created_at as string).toISOString(),
  started_at: r.started_at ? new Date(r.started_at as string).toISOString() : null,
  stopped_at: r.stopped_at ? new Date(r.stopped_at as string).toISOString() : null,
});

const toOnboardingAssignment = (r: Record<string, unknown>): OnboardingAssignment => ({
  user_id: String(r.user_id),
  experiment_id: String(r.experiment_id),
  variant_id: Number(r.variant_id),
  assigned_at: new Date(r.assigned_at as string).toISOString(),
});

/** A `food_ref` row as the wire shape — column names are already the field names. */
const toFoodRef = (r: Record<string, unknown>): FoodRef => ({
  id: String(r.id),
  source: String(r.source) as FoodRef["source"],
  name: String(r.name),
  name_de: r.name_de === null || r.name_de === undefined ? null : String(r.name_de),
  name_en: r.name_en === null || r.name_en === undefined ? null : String(r.name_en),
  names: json<Record<string, string>>(r.names, {}),
  category: r.category === null || r.category === undefined ? null : String(r.category),
  kcal_per_100g: nullableNum(r.kcal_per_100g),
  protein_g_per_100g: nullableNum(r.protein_g_per_100g),
  carbs_g_per_100g: nullableNum(r.carbs_g_per_100g),
  fat_g_per_100g: nullableNum(r.fat_g_per_100g),
  satfat_g_per_100g: nullableNum(r.satfat_g_per_100g),
  fiber_g_per_100g: nullableNum(r.fiber_g_per_100g),
  sugar_g_per_100g: nullableNum(r.sugar_g_per_100g),
  sodium_mg_per_100g: nullableNum(r.sodium_mg_per_100g),
  nutrients: json<Record<string, FoodNutrient>>(r.nutrients, {}),
  portions: json<FoodPortion[]>(r.portions, []),
  source_url: r.source_url === null || r.source_url === undefined ? null : String(r.source_url),
  attribution: json<string[]>(r.attribution, []),
});

/** An `off_product` row as the wire shape. */
const toOffProduct = (r: Record<string, unknown>): OffProduct => ({
  barcode: String(r.barcode),
  source: String(r.source) as OffProduct["source"],
  name: String(r.name),
  brand: r.brand === null || r.brand === undefined ? null : String(r.brand),
  serving_g: nullableNum(r.serving_g),
  package_g: nullableNum(r.package_g),
  kcal_per_100g: nullableNum(r.kcal_per_100g),
  protein_g_per_100g: nullableNum(r.protein_g_per_100g),
  carbs_g_per_100g: nullableNum(r.carbs_g_per_100g),
  fat_g_per_100g: nullableNum(r.fat_g_per_100g),
  satfat_g_per_100g: nullableNum(r.satfat_g_per_100g),
  fiber_g_per_100g: nullableNum(r.fiber_g_per_100g),
  sugar_g_per_100g: nullableNum(r.sugar_g_per_100g),
  sodium_mg_per_100g: nullableNum(r.sodium_mg_per_100g),
  nutriscore: r.nutriscore === null || r.nutriscore === undefined ? null : String(r.nutriscore),
  nova_group: nullableNum(r.nova_group),
  ingredients: r.ingredients === null || r.ingredients === undefined ? null : String(r.ingredients),
  image_url: r.image_url === null || r.image_url === undefined ? null : String(r.image_url),
  data: json<Record<string, unknown>>(r.data, {}),
});

const sponsorCodeOf = (row: unknown): SponsorCode => {
  const r = row as Record<string, unknown>;
  return {
    sponsorId: r.sponsor_id as string, login: r.login as string, days: Number(r.days), code: r.code as string,
    sentTo: (r.sent_to as string | null) ?? null, issuedAt: new Date(r.issued_at as string).toISOString(),
    redeemedAt: r.redeemed_at === null ? null : new Date(r.redeemed_at as string).toISOString(),
  };
};

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const nullableNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function savedMealFrom(r: Record<string, unknown>): SavedMeal {
  return {
    id: String(r.id), source_meal_id: String(r.source_meal_id), name: String(r.name), items: json<MealItem[]>(r.items, []),
    kcal: num(r.kcal), protein_g: num(r.protein_g), carbs_g: num(r.carbs_g), fat_g: num(r.fat_g),
    satfat_g: num(r.satfat_g), fiber_g: num(r.fiber_g), sugar_g: num(r.sugar_g), sodium_mg: num(r.sodium_mg),
    created_at: new Date(String(r.created_at)).toISOString(),
  };
}

function toHealthDay(r: Record<string, unknown>): HealthDay {
  const day = emptyHealthDay(String(r.date));
  for (const f of HEALTH_FIELDS) {
    const v = r[f.key];
    day[f.key] = v === null || v === undefined ? null : Number(v);
  }
  return day;
}


function toHealthWorkout(r: Record<string, unknown>): StoredHealthWorkout {
  return {
    id: String(r.id), date: String(r.date), kind: Number(r.kind),
    start: new Date(r.start_at as string).toISOString(),
    end: new Date(r.end_at as string).toISOString(),
    kcal: r.kcal === null || r.kcal === undefined ? null : Number(r.kcal),
    activeEnergy: r.active_energy === true,
  };
}

function toProfile(r: UserRow): Profile {
  return {
    user_id: String(r.id),
    lang: (r.lang ?? "en") as Lang,
    goal: (r.goal ?? null) as Profile["goal"],
    sex: (r.sex ?? null) as Profile["sex"],
    birth_year: nullableNum(r.birth_year),
    height_cm: nullableNum(r.height_cm),
    weight_kg: nullableNum(r.weight_kg),
    weight_measured_at: r.weight_measured_at
      ? new Date(r.weight_measured_at as string).toISOString()
      : null,
    target_weight_kg: nullableNum(r.target_weight_kg),
    activity: migrateActivityLevel(r.activity as string | null),
    pace: (r.pace ?? null) as Profile["pace"],
    units: (r.units ?? null) as Profile["units"],
    // Unknown members drop on the read the way patchProfile drops them on the write: a tag from a
    // newer binary is unrenderable here, not wrong.
    struggles: r.struggles === null || r.struggles === undefined
      ? null
      : ((r.struggles as string[]).filter((s) => (STRUGGLES as readonly string[]).includes(s)) as Struggle[]),
    counted_before: (COUNTED_BEFORE as readonly string[]).includes(String(r.counted_before))
      ? (String(r.counted_before) as CountedBefore)
      : null,
    barriers: r.barriers === null || r.barriers === undefined
      ? null
      : ((r.barriers as string[]).filter((s) => (BARRIERS as readonly string[]).includes(s)) as Barrier[]),
    situations: r.situations === null || r.situations === undefined
      ? null
      : ((r.situations as string[]).filter((s) => (SITUATIONS as readonly string[]).includes(s)) as Situation[]),
    streak_goal_days: (STREAK_GOALS as readonly number[]).includes(Number(r.streak_goal_days))
      ? (Number(r.streak_goal_days) as StreakGoal)
      : null,
    fiber_goal_g: r.fiber_goal_g === null || r.fiber_goal_g === undefined ? null : Number(r.fiber_goal_g),
    sugar_goal_g: r.sugar_goal_g === null || r.sugar_goal_g === undefined ? null : Number(r.sugar_goal_g),
    sodium_goal_mg: r.sodium_goal_mg === null || r.sodium_goal_mg === undefined ? null : Number(r.sodium_goal_mg),
    milestone_celebrations: r.milestone_celebrations !== false,
    streak_on_home: r.streak_on_home !== false,
    addback_burned: r.addback_burned !== false,
    addback_rollover: r.addback_rollover !== false,
    meal_focus_offer: r.meal_focus_offer !== false,
    country: (r.country ?? null) as string | null,
    restrictions: (r.restrictions ?? []) as string[],
    medical_limitations: (r.medical_limitations ?? null) as string | null,
    food_allergies: (r.food_allergies ?? null) as string | null,
    product_limitations: (r.product_limitations ?? null) as string | null,
    onboarded_at: r.onboarded_at ? new Date(r.onboarded_at as string).toISOString() : null,
    filled_fields: (r.filled_fields ?? []) as string[],
  };
}

/**
 * `healthScore` is COMPUTED AT READ (#118) — from the row's own nutrients and stored `verdicts`,
 * plus the caller's declared `restrictions`, which the meal-returning methods fetch once per call.
 * Never a column: every input is already stored, and a stored copy could disagree with them.
 */
function toMeal(r: MealRow, restrictions: readonly string[]): MealRecord {
  const meal = {
    id: String(r.id),
    user_id: String(r.user_id),
    ts: new Date(r.ts as string).toISOString(),
    date: String(r.date),
    isFood: Boolean(r.is_food),
    items: json<MealItem[]>(r.items, []),
    kcal: num(r.kcal),
    protein_g: num(r.protein_g),
    carbs_g: num(r.carbs_g),
    fat_g: num(r.fat_g),
    satfat_g: num(r.satfat_g),
    fiber_g: num(r.fiber_g),
    sugar_g: num(r.sugar_g),
    sodium_mg: num(r.sodium_mg),
    verdicts: json<MealVerdicts>(r.verdicts, {}),
    confidence: (r.confidence ?? "") as string,
    notes: (r.notes ?? "") as string,
    corrected: Boolean(r.corrected),
    model: (r.model ?? null) as string | null,
    question: json<MealQuestion | null>(r.question, null),
    photos: num(r.photos),
    photo_compression: (r.photo_compression === null || r.photo_compression === undefined ? null : num(r.photo_compression)),
    ...(r.logged_zone ? { logged_zone: r.logged_zone as string } : {}),
    photo_max_edge: (r.photo_max_edge === null || r.photo_max_edge === undefined ? null : num(r.photo_max_edge)),
    focus: json<MealFocus | null>(r.focus, null),
    label: json<MealLabel | null>(r.label, null),
    portions: json<MealPortions | null>(r.portions, null),
  };
  return { ...meal, healthScore: healthScore(meal, restrictions) };
}

function toChat(r: Record<string, unknown>): ChatMessage {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    seq: num(r.seq),
    ts: new Date(r.ts as string).toISOString(),
    role: r.role as ChatMessage["role"],
    kind: r.kind as ChatMessage["kind"],
    text: (r.text as string | null) ?? null,
    mealId: (r.meal_id as string | null) ?? null,
    event: (r.event as ChatMessage["event"]) ?? null,
    clientId: (r.client_id as string | null) ?? null,
    replyTo: (r.reply_to as string | null) ?? null,
    pendingId: (r.pending_id as string | null) ?? null,
    speaker: (r.speaker as ChatMessage["speaker"]) ?? null,
    intent: (r.intent as ChatMessage["intent"]) ?? null,
    model: (r.model as string | null) ?? null,
    analysisId: r.analysis_id === null || r.analysis_id === undefined ? null : String(r.analysis_id),
    ...(r.held_state === null || r.held_state === undefined ? {} : {
      heldState: r.held_state as HeldMessageState,
      heldCapturedAt: r.held_captured_at === null || r.held_captured_at === undefined ? null : new Date(r.held_captured_at as string | Date).toISOString(),
      heldFocusMealId: (r.held_focus_meal_id as string | null) ?? null,
      heldFocusMealNote: r.held_focus_note === true,
    }),
    ...(r.quote_id === null || r.quote_id === undefined ? {} : {
      quote: { lineId: String(r.quote_id), role: r.quote_role as ChatMessage["role"], text: (r.quote_text as string | null) ?? "" },
    }),
  };
}

const toBigintArray = (v: unknown): number[] => {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v === "string" && v.startsWith("{") && v.endsWith("}")) {
    return v.slice(1, -1).split(",").filter((x) => x !== "").map(Number);
  }
  return [];
};

function toHeld(r: Record<string, unknown>): HeldMessage {
  return {
    userId: String(r.user_id), clientId: String(r.client_id), text: String(r.text),
    focusMealId: (r.focus_meal_id as string | null) ?? null,
    focusMealNote: r.focus_note === true,
    capturedAt: r.captured_at === null || r.captured_at === undefined ? null : new Date(r.captured_at as string | Date).toISOString(),
    timezone: (r.timezone as string | null) ?? null,
    lineSeq: num(r.line_seq), answerSeqs: toBigintArray(r.answer_seqs),
    state: r.state as HeldMessageState,
    createdAt: new Date(r.created_at as string | Date).getTime(),
    releasedAt: r.released_at === null || r.released_at === undefined ? null : new Date(r.released_at as string | Date).getTime(),
    settledAt: r.settled_at === null || r.settled_at === undefined ? null : new Date(r.settled_at as string | Date).getTime(),
  };
}

/** bytea comes back from Bun.sql as a Buffer; the `\\x…` hex form is accepted in case a driver answers that way. */
function toBytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (typeof v === "string" && v.startsWith("\\x")) return Uint8Array.from(Buffer.from(v.slice(2), "hex"));
  throw new Error("bytea column came back in an unexpected shape");
}

const toPhoto = (r: Record<string, unknown>): StoredPhoto =>
  ({ position: Number(r.position), mime: String(r.mime), bytes: toBytes(r.bytes) });

/** The profile columns a patch may write. A key outside this list is ignored, not interpolated. */
const PROFILE_COLUMNS = [
  "lang", "goal", "sex", "birth_year", "height_cm", "weight_kg", "target_weight_kg",
  "activity", "pace", "units", "struggles", "counted_before", "barriers", "situations", "streak_goal_days", "fiber_goal_g", "sugar_goal_g", "sodium_goal_mg", "milestone_celebrations", "streak_on_home", "addback_burned", "addback_rollover", "meal_focus_offer", "country", "restrictions", "medical_limitations",
  "food_allergies", "product_limitations", "onboarded_at", "weight_measured_at",
] as const;

/** The columns whose write moves `meals.version` (#2695): the numbers and what describes them. A write touching any of these invalidates a read taken before it. Must match `NUMBER_KEYS` in `store.memory.ts`. */
const NUMBER_COLUMNS = new Set(["items", "kcal", "protein_g", "carbs_g", "fat_g", "satfat_g", "fiber_g", "sugar_g", "sodium_mg", "verdicts", "notes", "corrected", "model", "confidence", "portions"]);

/** The meal columns an update may write. Same rule, same reason. */
const MEAL_COLUMNS: Record<string, string> = {
  items: "items", kcal: "kcal", protein_g: "protein_g", carbs_g: "carbs_g", fat_g: "fat_g",
  satfat_g: "satfat_g", fiber_g: "fiber_g", sugar_g: "sugar_g", sodium_mg: "sodium_mg",
  verdicts: "verdicts", notes: "notes", corrected: "corrected", date: "date",
  question: "question", model: "model", confidence: "confidence", focus: "focus", label: "label", portions: "portions",
};

/**
 * A JS array → a Postgres array literal, e.g. `{"ldl","kidneys"}`.
 *
 * `Bun.sql` does not serialize JS arrays for a `text[]` column, in a tagged template OR in an
 * `unsafe` statement: the array is flattened to `ldl,kidneys` and Postgres answers `malformed array
 * literal`. (`sql.array()` exists but stores each element with its quotes embedded, which is worse
 * — it round-trips as `"ldl"` rather than `ldl`.) Verified against a real database; the in-memory
 * store accepted the raw array happily, so onboarding with any restriction would have 500ed in
 * production while the whole suite stayed green.
 *
 * THE RESULT IS BOUND AS A PARAMETER, never interpolated into SQL, so this is array-literal syntax
 * and not an injection surface — a malformed value is a parse error, not an escape. The quoting
 * still follows Postgres' rules exactly (backslash and double-quote are backslash-escaped) because
 * these values arrive from requests, and "our vocabulary happens to be safe today" is not a
 * property worth depending on.
 */
function toPgTextArray(values: readonly string[]): string {
  if (values.length === 0) return "{}";
  const quoted = values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  return `{${quoted.join(",")}}`;
}

/**
 * jsonb → JS, tolerating a value that was stored double-encoded.
 *
 * The write paths bind the objects themselves (the driver encodes a value bound to a jsonb
 * parameter), but a row written before #339 holds a jsonb string, and reading it as an array
 * would hand the app a string it renders as nothing. Parsing defensively here repairs those
 * rows on read instead of requiring a migration to find them.
 */
function json<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

interface JobRow {
  user_id: string; client_id: string; kind: string; request_version: number; request: unknown; state: "queued" | "running" | "settled";
  attempts: number; step: number; items: unknown; lease_owner: string | null; lease_until: Date | null; meal_id: string | null;
  analysis_id: string | null; removed_at: Date | null; followed_until: Date | null; pushed_at: Date | null;
  created_at: Date; updated_at: Date; outcome: unknown;
}
const ms = (d: Date | null): number | null => (d === null ? null : new Date(d).getTime());
const toJob = (r: JobRow): JobRecord => ({
  userId: r.user_id, clientId: r.client_id, kind: r.kind, requestVersion: r.request_version,
  request: json<object>(r.request, {}), state: r.state, attempts: r.attempts, step: r.step,
  items: json<object[]>(r.items, []), leaseOwner: r.lease_owner, leaseUntil: ms(r.lease_until), mealId: r.meal_id,
  analysisId: r.analysis_id, removedAt: ms(r.removed_at), followedUntil: ms(r.followed_until), pushedAt: ms(r.pushed_at),
  createdAt: new Date(r.created_at).getTime(), updatedAt: new Date(r.updated_at).getTime(),
  outcome: json<object | null>(r.outcome, null),
});

/**
 * The sign-in providers as a SQL array literal, derived from `signsIn` rather than typed out again:
 * the predicate is the rule, and a second copy of it inside a query is the one that goes stale.
 *
 * BUILT BY HAND, like `getMeals`'s id list and for the same reason — Bun.sql sends a JS array as a
 * bare comma list, which Postgres rejects as an array literal. Every value here is a compile-time
 * constant from `PROVIDERS`.
 */
const SIGN_IN_PROVIDERS = `{${PROVIDERS.filter(signsIn).join(",")}}`;

/**
 * WHOSE ROWS EACH STORE METHOD IS ALLOWED TO TOUCH — the table that turns the policies above from a
 * rule into an enforced one.
 *
 * Every method is here, and the test "every store method is classified" fails naming any that is
 * not, so a method added later cannot quietly inherit either answer.
 *
 *  - a NUMBER is the argument position holding the user id. The wrapper declares that user for the
 *    length of the call, and the database then refuses every row belonging to anybody else — which
 *    is what makes a forgotten `user_id = ?` return nothing instead of returning the table.
 *  - a FUNCTION is the same thing where the id arrives inside a record rather than as an argument.
 *  - "unscoped" declares `app.unscoped` instead, and every one of them is a deliberate decision
 *    with a reason beside it. This is the escape hatch, and it is spelled out precisely so that
 *    adding one is an edit a reviewer sees.
 *  - "raw" runs no transaction at all — the method opens its own when it needs one, and the
 *    entry carries the reason (`close`, which ends the pool, is not alone).
 */
export type Scoping = number | "unscoped" | "raw" | ((args: readonly unknown[]) => unknown);

export const SCOPE: Readonly<Record<string, Scoping>> = {
  // ── Resolving WHO somebody is. None of these can name a user first: that is their output, not
  // their input, and a credential is the only thing they are given.
  upsertDeviceUser: "unscoped",
  createUser: "unscoped",
  userIdForToken: "unscoped",
  userIdForIdentity: "unscoped",
  identityFor: "unscoped",
  claimPairingCode: "unscoped",
  // The assistants' credentials (#1180), for the same reason: each is given a secret and nothing else.
  spendMcpCode: "unscoped",
  refreshMcpConnection: "unscoped",
  mcpAccess: "unscoped",
  revokeMcpToken: "unscoped",
  // Email sign-in codes name an ADDRESS, and the account is what a spend resolves to — there is
  // no user to scope them by. The address itself is the row's only scope, in the predicate.
  putEmailCode: "unscoped",
  spendEmailCode: "unscoped",
  restoreEmailCode: "unscoped",
  unsendEmailCode: "unscoped",
  // A token is revoked by the token. The holder of a session is signing it out and the row is the
  // only thing naming the account.
  revokeToken: "unscoped",

  // ── Operations that span TWO accounts, and would refuse half their own work under either one.
  mergeUsers: "unscoped",
  moveIdentity: "unscoped",
  moveEntitlement: "unscoped",
  mergedInto: "unscoped",
  // One Expo push token is one INSTALLATION, and the upsert deliberately MOVES it between accounts
  // when a phone signs into a different one — the invariant on `push_tokens`. Scoped to the new
  // owner, the policy would hide the existing row and the move would become a duplicate.
  putPushToken: "unscoped",

  // ── Cross-user by definition: the admin surface, the funnel.
  hasAdmin: "unscoped",
  adminListUsers: "unscoped",
  adminMetrics: "unscoped",
  onboardingFunnel: "unscoped",
  // The per-account funnel (#812): the admin's read over every account, like `onboardingFunnel`
  // itself — `userId` inside the query narrows the same read to one account for the Accounts detail.
  adminOnboardingFlow: "unscoped",
  // The loader's people counter: one number over every account, no row of anybody's comes back.
  countOnboardedSince: "unscoped",
  pushAudience: "unscoped",
  sendsAwaitingReceipt: "unscoped",
  expireStuckSends: "unscoped",
  pushOpenStats: "unscoped",
  listCampaigns: "unscoped",
  getCampaign: "unscoped",
  createCampaign: "unscoped",
  updateCampaign: "unscoped",
  markCampaignRunning: "unscoped",
  campaignsKilled: "unscoped",
  setCampaignsKilled: "unscoped",
  campaignReport: "unscoped",

  // ── Sweeps. Global by definition — scoped to one user they would sweep one user.
  forgetTurnOutcomes: "unscoped",
  // "raw": the sweep takes a second connection per account, and the wrapper's transaction would
  // hold the first for the whole of it — at maxConnections 1 the first `pool.begin` waits on the
  // connection its own method keeps (#1405). Its caller opens no store call (`index.ts` — it runs
  // when a replica takes leadership, then daily), so no ambient transaction exists to keep.
  pruneAbandonedAccounts: "raw",
  pruneExpiredTokens: "unscoped",
  pruneMcp: "unscoped",
  pruneExpiredPendings: "unscoped",
  pruneHealthDaysBefore: "unscoped",

  // ── Rows belonging to nobody: the single-row admin copy.
  getOnboardingContent: "unscoped",
  putOnboardingContent: "unscoped",
  // The experiment rows belong to nobody either — the admin's definitions. The ASSIGNMENTS do:
  // `onboardingAssignment` and `putOnboardingAssignment` take the user id, `onboardingAssignments`
  // (plural) is the admin's per-experiment results read, unscoped like `onboardingFunnel`.
  listScreenTemplates: "unscoped",
  screenTemplate: "unscoped",
  putScreenTemplate: "unscoped",
  putTemplateAsset: "unscoped",
  templateAsset: "unscoped",
  knownTemplateAssets: "unscoped",
  listOnboardingExperiments: "unscoped",
  runningOnboardingExperiment: "unscoped",
  putOnboardingExperiment: "unscoped",
  startOnboardingExperiment: "unscoped",
  stopOnboardingExperiment: "unscoped",
  onboardingAssignment: 0,
  putOnboardingAssignment: 0,
  onboardingAssignments: "unscoped",
  // ieat-app#3194: one account's own servings, by the user id it is handed.
  recordOnboardingServed: 0,
  onboardingServed: 0,
  onboardingExperimentFunnel: "unscoped",
  onboardingExperimentPlaces: "unscoped",
  // The counter the admin saves and the experiment variants share — global, like the row it bumps.
  bumpOnboardingContentVersion: "unscoped",
  // The six system prompts. One set for the whole instance, admin-edited, no account anywhere.
  getPrompts: "unscoped",
  putPrompt: "unscoped",
  promptRevisions: "unscoped",
  switchEnabled: "unscoped",
  setSwitch: "unscoped",
  switchHistory: "unscoped",
  adminValue: "unscoped",
  setAdminValue: "unscoped",
  adminValueHistory: "unscoped",
  getNotificationCopy: "unscoped",
  putNotificationCopy: "unscoped",
  getOnboardingExamples: "unscoped",
  putOnboardingExamples: "unscoped",
  listPushTemplates: "unscoped",
  seedPushTemplates: "unscoped",
  putPushTemplate: "unscoped",

  // ── The food catalog: global reference data, like the copy tables above.
  searchFoods: "unscoped",
  foodById: "unscoped",
  // `foodCandidates` reads only the in-memory index (#615) — no table, so no transaction.
  foodCandidates: "raw",
  // `food_ref` is nobody's rows, so the rebuild over the whole table is unscoped too.
  refreshFoodIndex: "unscoped",
  offProductByBarcode: "unscoped",
  putFoodRefs: "unscoped",
  putOffProducts: "unscoped",

  // Held typed messages: one account's rows, by the user id first argument — except the restart
  // scan, which cannot know whom to scan before it reads the table.
  holdMessage: 0,
  getHeldMessage: 0,
  activeHeldMessages: 0,
  accessibleHeldAccounts: "unscoped",
  releaseNextHeldMessage: 0,
  settleHeldMessage: 0,
  removeHeldMessage: 0,
  writeHeldAnswer: 0,

  // ── The pool itself, and the election that lives beside it on its own connection.
  tryLeadership: "raw",
  releaseLeadership: "raw",
  close: "raw",
  // A LISTEN on its own connection: it reads no row, and a transaction around it would hold a
  // pooled connection for nothing. The payload names a user, so the engine routes it only to that
  // user's followers, and they re-read through the scoped `getJob`.
  onJobNotify: "raw",

  // ── Referrals (#899): each of these reads or writes ANOTHER account's row by design.
  // Redeeming looks the referrer up by code; the grant writes the referrer's week from a webhook
  // delivery; the stats count the friends' rows. Each still names the account it acts for.
  redeemReferral: "unscoped",
  // Campaign codes (S4, #3695): the table is nobody's and the redemption also writes the account's
  // `bonus_until` in the same statement, so both are unscoped and each names the account it acts for.
  promoCode: "unscoped",
  putPromoCode: "unscoped",
  createPromoCode: "unscoped",
  promoCodes: "unscoped",
  disablePromoCode: "unscoped",
  redeemPromoCampaign: "unscoped",
  issueSponsorCode: "unscoped",
  sponsorCodeSent: "unscoped",
  sponsorCodes: "unscoped",
  redeemSponsorCode: "unscoped",
  hasPromoRedemption: 0,
  grantReferralWeek: "unscoped",
  // Its refund, from the same webhook: the referrer's row again.
  revokeReferralWeek: "unscoped",
  referralOf: "unscoped",
  referrerOf: 0,
  // The invite page is opened by nobody signed in: the code names the referrer whose count it is.
  recordReferralOpen: "unscoped",
  // A refusal names nobody, and the admin's view counts every account's rows.
  recordReferralRefusal: "unscoped",
  referralStats: "unscoped",

  // ── Everything else names its user, and almost always first.
  issueToken: 0,
  bonusUntil: 0,
  bankedDays: 0,
  recordReferralShare: 0,
  revokeBrowserSession: 0,
  revokeTokensFor: 0,
  addIdentity: 0,
  setIdentityEmail: 0,
  removeIdentity: 0,
  listIdentities: 0,
  identitySubject: 0,
  emailForUser: 0,
  putPairingCode: 0,
  putMcpCode: 0,
  openMcpConnection: 0,
  mcpConnections: 0,
  revokeMcpConnection: 0,
  revokeMcpConnections: 0,
  roleOf: 0,
  setRole: 0,
  isStaff: 0,
  setStaff: 0,
  staffLangs: "unscoped",
  // S8: the sign-up consent stamps — an account's own rows, like every other write here.
  recordConsent: 0,
  pushOffersOf: 0,
  setPushOffers: 0,
  pushOffOf: 0,
  setPushOff: 0,
  mealRemindersOf: 0,
  setMealReminders: 0,
  consentOf: 0,
  getProfile: 0,
  patchProfile: 0,
  swapRestrictions: 0,
  getEntitlement: 0,
  // The one user id in this codebase that comes out of a request body. Declaring it is TIGHTER than
  // not: the webhook then cannot write a row belonging to anybody but the account it names.
  putEntitlement: 0,
  // Every delivery is logged, including one naming no account of ours (a TRANSFER, RevenueCat's own
  // anonymous id), which no declared user could write. Insert-only, behind the webhook's secret.
  recordRevenueCatEvent: "unscoped",
  revenueCatEventsOf: 0,
  // A cross-account aggregate by definition; its result rows carry counts, never user ids.
  promoStats: "unscoped",
  acquisitionOf: 0,
  // From the app's own token, or from the webhook naming the account as `putEntitlement` does.
  putAcquisition: 0,
  putPendingAttribution: 0,
  pendingAttributionsOf: 0,
  // The cluster retry loop claims across accounts; the rows it returns go only to that engine loop.
  claimPendingAttributions: "unscoped",
  reschedulePendingAttribution: 0,
  settlePendingAttribution: 0,
  settlePendingAttributionByToken: 0,
  webAttributionConsentOf: 0,
  setWebAttributionConsent: 0,
  adoptWebAttributionConsent: 0,
  dropPushToken: 0,
  pushTokensFor: 0,
  setTimezone: 0,
  setChannel: 0,
  timezoneOf: 0,
  claimPushSlot: 0,
  pushSlotFree: 0,
  getPushDailyMax: 0,
  setPushDailyMax: 0,
  createSend: 0,
  settleSend: 0,
  sendLogFor: 0,
  recentSends: "unscoped",
  recordPushOpen: 0,
  recordPushDelivered: 0,
  hasCampaignSend: 0,
  claimCampaignSend: 0,
  recordOnboardingEvents: 0,
  getMeal: 0,
  getMeals: 0,
  updateMeal: 0,
  deleteMeal: 0,
  deleteMealForUndo: 0,
  mealUndo: 0,
  restoreDeletedMeal: 0,
  pruneMealUndo: "unscoped",
  mealsForDate: 0,
  mealMirrorRows: 0,
  mealDates: 0,
  mealsSince: 0,
  putPhotos: 0,
  appendPhotos: 0,
  getPhotos: 0,
  getPhoto: 0,
  totalsSince: 0,
  recordPortionCorrections: 0,
  saveMeal: 0,
  listSavedMeals: 0,
  getSavedMeal: 0,
  deleteSavedMeal: 0,
  portionPriors: 0,
  appendChat: 0,
  chatBefore: 0,
  countUserChat: 0,
  getLine: 0,
  photoLineFor: 0,
  carrierLineFor: 0,
  deleteLine: 0,
  deleteMealLines: 0,
  deleteMealComments: 0,
  updateLineText: 0,
  getPending: 0,
  pendingsFor: 0,
  dropPending: 0,
  landPending: 0,
  updatePending: 0,
  setPendingDate: 0,
  getMealVersioned: 0,
  updateMealIfVersion: 0,
  countUserPhotos: 0,
  countUserAnalyses: 0,
  getFreeAnalyses: 0,
  setFreeAnalyses: 0,
  recordAnalysis: 0,
  recordLlmCall: 0,
  llmCalls: 0,
  addCost: 0,
  recordTiming: 0,
  analysisCosts: 0,
  undoAnalysis: 0,
  // The recognizer's answer (ieat-app#3422): a user's own rows for the write and the attach; the
  // list and the detail are the admin's review read, unscoped like every admin surface read.
  recordRecognition: 0,
  attachRecognitionMeal: 0,
  adminRecognitions: "unscoped",
  adminRecognition: "unscoped",
  putHealthDays: 0,
  healthDaysSince: 0,
  healthWorkoutsForDate: 0,
  healthWorkoutsSince: 0,
  putWeight: 0,
  deleteWeight: 0,
  milestoneMeals: 0,
  getMilestones: 0,
  earnMilestones: 0,
  seeMilestones: 0,
  closedDayEvaluatedOn: 0,
  stampClosedDayEvaluated: 0,
  weightsSince: 0,
  claimTurn: 0,
  enqueueJob: 0,
  getJob: 0,
  listJobs: 0,
  jobPhotos: 0,
  jobProgress: 0,
  followJob: 0,
  removeJob: 0,
  settleJob: 0,
  claimPush: 0,
  chargeAnalysis: 0,
  landJobMeal: 0,
  bindJobMeal: 0,
  // They choose whose job runs, or sweep every account's, and read no content: the lease is the
  // only thing they decide on.
  claimJob: "unscoped",
  heartbeatJobs: "unscoped",
  releaseJobs: "unscoped",
  expireJobs: "unscoped",
  forgetJobs: "unscoped",
  getTurn: 0,
  settleTurn: 0,
  // The cascade takes tokens, meals, photos, the thread and the rest with the row. Referential
  // actions bypass row security by design, so scoping this to the account being erased is safe.
  deleteUser: 0,

  // ── The id arrives inside the record rather than beside it.
  insertMeal: (args) => (args[0] as { user_id: string }).user_id,
  putPending: (args) => (args[0] as { userId: string }).userId,
};

/** A selected users row as a `ClockedEntitlement`: null when the row holds no record. */
function clockedEntitlement(r: Record<string, unknown>): ClockedEntitlement | null {
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  if (!r.entitlement_event_at) return null;
  return {
    expiresAt: iso(r.entitlement_expires_at), expiresEventAt: iso(r.entitlement_expires_event_at),
    trial: r.entitlement_trial === true, productId: (r.entitlement_product_id as string | null) ?? "",
    lifetimeProductId: (r.entitlement_lifetime_product_id as string | null) ?? null,
    lifetimeEventAt: iso(r.entitlement_lifetime_event_at), eventAt: iso(r.entitlement_event_at)!,
    sandbox: r.entitlement_sandbox === true, store: (r.entitlement_store as string | null) ?? null,
  };
}

/** Each account's record with both grant clocks, its row locked: null holds none, absent is no account. */
async function lockEntitlements(tx: TransactionSQL, ids: string[]): Promise<Record<string, ClockedEntitlement | null>> {
  const rows = await tx`
    select id, entitlement_expires_at, entitlement_expires_event_at, entitlement_trial, entitlement_sandbox,
           entitlement_product_id, entitlement_lifetime_product_id, entitlement_lifetime_event_at,
           entitlement_event_at, entitlement_store
    from users where id = any(${uuidArray(ids)}::uuid[]) order by id for update`;
  return Object.fromEntries(rows.map((r: Record<string, unknown>) => [String(r.id), clockedEntitlement(r)]));
}

/** The account's record AND free-day state from the one locked row — never a map keyed on the
 *  caller's string, whose case the caller need not have lowered (#1398). Absent is no account. */
async function lockPurchaseState(tx: TransactionSQL, id: string): Promise<{ record: ClockedEntitlement | null; free: FreeDaysState } | null> {
  const rows = await tx`
    select entitlement_expires_at, entitlement_expires_event_at, entitlement_trial, entitlement_sandbox,
           entitlement_product_id, entitlement_lifetime_product_id, entitlement_lifetime_event_at,
           entitlement_event_at, entitlement_store, bonus_until, referral_banked_days
    from users where id = ${id} for update`;
  const r = rows[0] as Record<string, unknown> | undefined;
  if (r === undefined) return null;
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  return {
    record: clockedEntitlement(r),
    free: {
      subscriptionExpiresAt: iso(r.entitlement_expires_at),
      bonusUntil: iso(r.bonus_until),
      bankedDays: num(r.referral_banked_days),
    },
  };
}

/** The account's free-day state with its row locked for the decision. Absent is no account. */
async function lockFreeDays(tx: SQL, id: string): Promise<FreeDaysState | null> {
  const rows = await tx`
    select entitlement_expires_at, bonus_until, referral_banked_days
    from users where id = ${id} for update`;
  const r = rows[0] as Record<string, unknown> | undefined;
  if (r === undefined) return null;
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  return {
    subscriptionExpiresAt: iso(r.entitlement_expires_at),
    bonusUntil: iso(r.bonus_until),
    bankedDays: num(r.referral_banked_days),
  };
}

async function writeFreeDays(tx: SQL, id: string, state: FreeDaysState): Promise<void> {
  await tx`
    update users set
      bonus_until = ${state.bonusUntil === null ? null : new Date(state.bonusUntil)},
      referral_banked_days = ${state.bankedDays}::int
    where id = ${id}`;
}

/**
 * The rows that say where a referral reward lives, locked BEFORE the account row so this method
 * and a refund or re-size take the two in one order. Both directions are writes now: a live period
 * can move a date into the bank, and a merge or transfer that leaves no live period folds the bank
 * back into a date. With `orReferred` the lock names rows where the accounts are the FRIEND too —
 * a merge repoints `referred_id`, so it must hold the account's own grant before any users row,
 * exactly as a delivery locks `referred_id = friend or referrer_id = any(...)`.
 */
async function lockReferralGrantsFor(tx: SQL, ids: string[], orReferred = false): Promise<void> {
  if (orReferred) {
    await tx`
      select referred_id from referral_grants
      where referred_id = any(${uuidArray(ids)}::uuid[]) or referrer_id = any(${uuidArray(ids)}::uuid[])
      order by referred_id for update`;
    return;
  }
  await tx`
    select referred_id from referral_grants
    where referrer_id = any(${uuidArray(ids)}::uuid[]) and revoked_at is null
    order by referred_id for update`;
}

async function lockReferralGrants(tx: TransactionSQL, id: string): Promise<void> {
  await lockReferralGrantsFor(tx, [id]);
}

async function bankDatedReferralGrants(tx: TransactionSQL, id: string): Promise<void> {
  await tx`
    update referral_grants set bucket = 'banked'
    where referrer_id = ${id} and bucket = 'bonus' and revoked_at is null`;
}

async function unbankReferralGrants(tx: TransactionSQL, id: string): Promise<void> {
  await tx`
    update referral_grants set bucket = 'bonus'
    where referrer_id = ${id} and bucket = 'banked' and revoked_at is null`;
}

/**
 * ONE GATE BEFORE ANY ROW for every writer that spans accounts (#1381): transaction-scoped advisory
 * locks on `account:`+id — the key `mergeUsers` and `chargeAnalysis` already use — taken in ONE
 * order, by the hashed key, never by role. A first payment locks no grant row, and friend-then-
 * referrer would cycle on two accounts that referred each other; only an order every writer shares
 * cannot close a lock cycle. Row-order still holds under the gate: grant rows before account rows.
 */
async function lockAccounts(tx: SQL, ids: string[]): Promise<void> {
  await tx`
    select pg_advisory_xact_lock(k) from (
      select distinct hashtext('account:' || (id::uuid)::text) as k from unnest(${uuidArray(ids)}::text[]) as id order by k
    ) keys order by k`;
}

/** Free days from a code. `freeDays` decides whether they wait in the bank or are a dated week. */
async function creditDays(tx: TransactionSQL, id: string, days: number, at: Date): Promise<void> {
  const state = await lockFreeDays(tx, id);
  if (state === null) return;
  await writeFreeDays(tx, id, freeDays(state, { kind: "credit", days, at: at.getTime() }));
}

async function writeEntitlement(tx: TransactionSQL, id: string, e: ClockedEntitlement): Promise<void> {
  const at = (v: string | null) => (v === null ? null : new Date(v));
  await tx`
    update users set
      entitlement_expires_at = ${at(e.expiresAt)}, entitlement_expires_event_at = ${at(e.expiresEventAt)},
      entitlement_trial = ${e.trial === true}, entitlement_sandbox = ${e.sandbox === true}, entitlement_product_id = ${e.productId},
      entitlement_store = ${e.store ?? null},
      entitlement_lifetime_product_id = ${e.lifetimeProductId},
      entitlement_lifetime_event_at = ${at(e.lifetimeEventAt)}, entitlement_event_at = ${new Date(e.eventAt)}
    where id = ${id}`;
}

function toPendingAttribution(r: Record<string, unknown>): PendingAttribution {
  return {
    id: String(r.id), userId: String(r.user_id), status: r.status as PendingAttribution["status"],
    token: r.token == null ? null : String(r.token), attempts: Number(r.attempts),
    nextAttemptAt: new Date(r.next_attempt_at as string).getTime(),
    expiresAt: new Date(r.expires_at as string).getTime(),
    claimId: r.claim_id == null ? null : String(r.claim_id),
  };
}

export async function postgresStore(
  databaseUrl: string,
  opts: StoreOptions = {},
): Promise<Store> {
  // The fallback only: `EAIT__BACKEND__DATABASE_MAX_CONNECTIONS` is where this is set, and
  // `index.ts` passes it in. Twenty-five, and it was ten until the policies arrived. That is not
  // arbitrary tuning: every
  // method below now runs inside a transaction for its whole duration, so this is a ceiling on
  // in-flight store CALLS where it used to be one on in-flight statements. Callers that fan out --
  // `engine/chat.ts` and `engine/entitlement.ts` each await two store calls at once -- turned ten
  // into about five concurrent requests. The image's `max_connections` is 100 and this is a
  // single-process backend, so twenty-five still leaves room for a `psql` and the nightly
  // `pg_dump` that cron runs, both of which want a connection at a moment nobody chose.
  const pool = new SQL(databaseUrl, { max: opts.maxConnections ?? 25 });

  // THE JOB QUEUE (#414) is pg-boss on this pool. Started BEFORE the migration below, which builds
  // `job_rows` over the pgboss schema `start()` creates. pg-boss migrates its own schema under its
  // own lock, so two replicas booting together is its problem, not ours. No `schedule`: nothing here
  // is cron. Its monitor (supervise) is what retries or fails a job whose heartbeat lapsed.
  const boss = new PgBoss({ db: fromBunSql(pool), schedule: false });
  boss.on("error", (e: unknown) => console.error("[eait] pg-boss:", e));
  await boss.start();
  const queues = new Map<string, Promise<string>>();
  // One queue per kind and request version, created on first use: a kind is code, never a migration.
  const jobQueue = (kind: string, version: number): Promise<string> => {
    const name = `${kind}-v${version}`;
    let q = queues.get(name);
    if (!q) {
      q = (async () => {
        const ensure = () => boss.createQueue(name, { retryLimit: 1, deleteAfterSeconds: 0 });
        if (!(await boss.getQueue(name))) await ensure().catch(async (e: unknown) => { if (!(await boss.getQueue(name))) throw e; });
        return name;
      })();
      q.catch(() => queues.delete(name));
      queues.set(name, q);
    }
    return q;
  };
  // pg-boss refuses a heartbeat window under ten seconds.
  const heartbeatSeconds = (leaseMs: number): number => Math.max(10, Math.ceil(leaseMs / 1000));

  /**
   * THE CONNECTION THE CURRENT CALL IS ON, or the pool when there is no call in progress.
   *
   * Under a deny-by-default policy a statement has to run on the connection that declared the user,
   * and there are ninety-nine of them below written against `sql`. Rather than thread a transaction
   * through every one — a rename that would touch this whole file and be wrong in exactly one place
   * — `sql` IS the current connection: a proxy that forwards each call to whatever transaction the
   * wrapper put in async context, and to the pool outside one.
   *
   * `AsyncLocalStorage` is what makes that safe under concurrency. Two requests interleaving hold
   * different contexts, so neither can reach the other's transaction; a module-level variable
   * would be the same bug as a session-level GUC, one level up.
   */
  const active = new AsyncLocalStorage<TransactionSQL>();
  const sql = new Proxy(function () {} as unknown as SQL, {
    apply: (_t, _this, args: unknown[]) =>
      (active.getStore() ?? pool)(...(args as Parameters<SQL>)),
    get: (_t, prop: string) => {
      const conn = (active.getStore() ?? pool) as unknown as Record<string, unknown>;
      const value = conn[prop];
      return typeof value === "function" ? value.bind(conn) : value;
    },
  }) as SQL;

  /** Why a claim would lose, or null when it would win. The `claimPushSlot` rule, read once. */
  const claimVerdict = async (
    userId: string, localDate: string, kind: PushKind, ref: string | null, defaultMax: number | null,
  ): Promise<"sender-taken" | "account-cap" | null> => {
    const sender = pushSenderOf(kind, ref);
    const mine = await sql`select 1 from push_claim
      where user_id = ${userId} and local_date = ${localDate} and sender = ${sender}`;
    if (mine.length > 0) return "sender-taken";
    // ROLLING DEPLOYS: the previous build holds the scheduled message in push_slot. Drop with the write.
    if (sender === "scheduled") {
      const old = await sql`select 1 from push_slot
        where user_id = ${userId} and local_date = ${localDate} and kind <> 'campaign'`;
      if (old.length > 0) return "sender-taken";
    }
    const own = await sql`select push_daily_max from users where id = ${userId}`;
    const max = own[0]?.push_daily_max === null || own[0]?.push_daily_max === undefined
      ? defaultMax : num(own[0].push_daily_max);
    if (max === null) return null;
    const n = await sql`select count(*)::int as n from push_claim where user_id = ${userId} and local_date = ${localDate}`;
    return num(n[0].n) >= max ? "account-cap" : null;
  };

  const applyProfilePatch = async (userId: string, patch: ProfilePatch): Promise<Profile> => {
      // `restrictions` is written by its OWN tagged-template statement, not through the dynamic
      // one below.
      //
      // A `text[]` parameter in an `unsafe` statement has no type context, so the driver flattens
      // the JS array to the text `ldl,kidneys` and Postgres rejects it — `malformed array literal`.
      // Adding `::text[]` does not help: the cast sees the already-flattened string. Hand-building
      // `{"ldl","kidneys"}` would work but puts quoting and escaping in our hands for a value that
      // reaches us from a request, and getting that wrong is an injection, not a bug.
      //
      // The tagged template infers the array type properly, so it is used instead. Found only by
      // running against real Postgres: the memory store accepted the array happily, so onboarding
      // with ANY restriction would have 500ed in production while every test passed.
      //
      // `struggles` is the same `text[]` shape and takes the same path — NULL, not '{}', when the
      // patch asks to clear it, because null is the never-asked marker resume reads.
      if (patch.restrictions !== undefined) {
        await sql`update users set restrictions = ${toPgTextArray(patch.restrictions)} where id = ${userId}`;
      }
      if (patch.filled_fields !== undefined) {
        await sql`update users set filled_fields = ${toPgTextArray(patch.filled_fields)} where id = ${userId}`;
      }
      if (patch.struggles !== undefined) {
        await sql`update users set struggles = ${patch.struggles === null ? null : toPgTextArray(patch.struggles)} where id = ${userId}`;
      }
      if (patch.barriers !== undefined) {
        await sql`update users set barriers = ${patch.barriers === null ? null : toPgTextArray(patch.barriers)} where id = ${userId}`;
      }
      if (patch.situations !== undefined) {
        await sql`update users set situations = ${patch.situations === null ? null : toPgTextArray(patch.situations)} where id = ${userId}`;
      }

      const entries = PROFILE_COLUMNS
        .filter((c) => c !== "restrictions" && c !== "struggles" && c !== "barriers" && c !== "situations" && (patch as Record<string, unknown>)[c] !== undefined)
        .map((c) => [c, (patch as Record<string, unknown>)[c]] as const);
      if (entries.length > 0) {
        // Column names come from the frozen list above, never from the patch's own keys, so no
        // caller-supplied string is ever interpolated into SQL. Values stay parameterised.
        const assignments = entries.map(([c], i) => `${c} = $${i + 2}`).join(", ");
        await sql.unsafe(
          `update users set ${assignments} where id = $1`,
          [userId, ...entries.map(([, v]) => v)],
        );
      }
      const rows = await sql`select * from users where id = ${userId}`;
      if (rows.length === 0) throw new Error("no such user");
      return toProfile(rows[0]);
  };

  /**
   * The transaction a multi-statement operation needs, reusing the one it is already inside.
   *
   * Every method reaches its body through the wrapper below, which has already opened a transaction
   * and declared the user — so this joins it. Bun REFUSES a `begin` on a transaction (it is not a
   * savepoint), which is why these read through here rather than calling `sql.begin` directly.
   */
  const inTx = <T>(body: (tx: TransactionSQL) => Promise<T>): Promise<T> => {
    const current = active.getStore();
    if (current) return body(current);
    return pool.begin((tx) => active.run(tx, () => body(tx))) as Promise<T>;
  };

  /** One thread line, at the sequence's next value or at an explicitly reserved one. */
  const insertChatLine = async (
    tx: TransactionSQL, userId: string, line: Parameters<Store["appendChat"]>[1][number], seq: number | null,
  ): Promise<number> => {
    const row = seq === null
      ? await tx`
        insert into chat_messages (id, user_id, ts, role, kind, text, meal_id, event, client_id, pending_id, speaker, intent, model, analysis_id, reply_to)
        values (${crypto.randomUUID()}, ${userId}, ${new Date(now())}, ${line.role}, ${line.kind},
                ${"text" in line ? line.text : null},
                ${line.kind === "meal" ? line.mealId : line.mealId ?? null},
                ${line.kind === "meal" ? line.event : null},
                ${line.role === "user" && line.kind === "text" ? line.clientId ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.pendingId ?? null : null},
                ${line.role === "assistant" ? line.speaker ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.intent ?? null : null},
                ${line.role === "assistant" && line.kind === "text" ? line.model ?? null : null},
                ${line.role === "user" ? line.analysisId ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.replyTo ?? null : null})
        returning seq`
      : await tx`
        insert into chat_messages (seq, id, user_id, ts, role, kind, text, meal_id, event, client_id, pending_id, speaker, intent, model, analysis_id, reply_to)
        values (${seq}, ${crypto.randomUUID()}, ${userId}, ${new Date(now())}, ${line.role}, ${line.kind},
                ${"text" in line ? line.text : null},
                ${line.kind === "meal" ? line.mealId : line.mealId ?? null},
                ${line.kind === "meal" ? line.event : null},
                ${line.role === "user" && line.kind === "text" ? line.clientId ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.pendingId ?? null : null},
                ${line.role === "assistant" ? line.speaker ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.intent ?? null : null},
                ${line.role === "assistant" && line.kind === "text" ? line.model ?? null : null},
                ${line.role === "user" ? line.analysisId ?? null : null},
                ${line.role === "user" && line.kind === "text" ? line.replyTo ?? null : null})
        returning seq`;
    return num(row[0].seq);
  };

  /** The line's held words and any offer keyed to them go with the line, in the same statement batch. */
  const clearHeldLineData = async (tx: TransactionSQL, userId: string, clientId: string): Promise<void> => {
    if (HELD_MESSAGE_TRANSITIONS.held.includes("removed") && HELD_MESSAGE_TRANSITIONS.released.includes("removed")) {
      await tx`
        update held_messages set text = '',
          state = case when state in ('held', 'released') then 'removed' else state end,
          settled_at = case when state in ('held', 'released') then ${new Date(now())} else settled_at end
        where user_id = ${userId} and client_id = ${clientId}`;
    } else {
      await tx`update held_messages set text = '' where user_id = ${userId} and client_id = ${clientId}`;
    }
    await tx`delete from pendings where user_id = ${userId} and held_client_id = ${clientId}`;
  };

  /**
   * Delete one of this account's lines inside the caller's transaction. `failedHeldOnly` is the
   * resend rule: the line goes only when the held row behind it is `failed`; every other line is
   * ignored rather than an error.
   */
  const deleteChatLineInTx = async (
    tx: TransactionSQL, userId: string, lineId: string, failedHeldOnly = false,
  ): Promise<boolean> => {
    if (!UUID.test(lineId)) return false;
    const rows = failedHeldOnly
      ? await tx`
          delete from chat_messages c using held_messages h
          where c.id = ${lineId} and c.user_id = ${userId}
            and h.user_id = c.user_id and h.line_seq = c.seq and h.state = 'failed'
          returning c.client_id`
      : await tx`delete from chat_messages where id = ${lineId} and user_id = ${userId} returning client_id`;
    if (rows.length === 0) return false;
    const clientId = rows[0].client_id as string | null;
    if (clientId !== null) await clearHeldLineData(tx, userId, clientId);
    return true;
  };

  /**
   * The ONE referral decision, run under the account gate (#1381): read the view under the locks,
   * `decideReferralReward` says what the grant row becomes and where its days move, and that is
   * written — the methods hold no day arithmetic of their own, so memory and Postgres cannot drift.
   *
   * The referrer comes from an UNLOCKED read first: `mergeUsers` repoints `referred_by` and
   * `referrer_id` under its own gate, so the set the decision names — friend, friend.referred_by,
   * grant.referrer_id (the last two differ after a merge) — is re-checked under the locks and the
   * try redone on the grown set, at most REFERRAL_LOCK_ATTEMPTS times. Each try is a SAVEPOINT of
   * the wrapper's one transaction — `inTx` only JOINS it, so a bare redo would take the next
   * `lockAccounts` while still holding the abandoned try's keys and rows, the out-of-order take
   * the gate exists to exclude; `rollback to savepoint` gives them back. A delivery that still
   * cannot settle throws: the webhook answers 500, and RevenueCat sends it again.
   */
  const REFERRAL_LOCK_ATTEMPTS = 3;
  // Thrown to leave a try whose view outgrew the gated set — the savepoint rollback carries out
  // every lock that try took; caught only by the loop below, never the caller.
  class ReferralRetry extends Error {}
  const deliverReferralReward = async (referredIdArg: string, event: ReferralRewardEvent): Promise<boolean> => {
    // Ids arrive as text but the rows compare as uuids: an upper-cased id is the same account.
    let referredId = referredIdArg.toLowerCase();
    const accounts = new Set<string>([referredId]);
    const hint = await sql`
      select u.referred_by::text as referrer,
             (select g.referrer_id::text from referral_grants g where g.referred_id = u.id) as granted
        from users u where u.id = ${referredId}::uuid`;
    for (const id of [hint[0]?.referrer, hint[0]?.granted]) if (typeof id === "string") accounts.add(id);
    for (let attempt = 0; ; attempt++) {
      let settled: { applied: boolean };
      try {
        settled = await inTx((tx) => tx.savepoint(async (sp) => {
          await lockAccounts(sp, [...accounts]);
          // EVERY grant row the decision may touch, BEFORE any users row, in ONE referred_id order:
          // the friend's own AND the grants of every referrer the view may name — the banked-fold
          // relabel writes other friends' grants, and taking one after a users row closes the cycle
          // a merge opens when two friends referred each other (grants before users, always).
          const referrerIds = [...accounts].filter((id) => id !== referredId);
          const gRows = await sp`
            select referred_id::text, referrer_id::text, event_at, days, transaction_id, original_transaction_id, revoked_at, bucket
            from referral_grants
            where referred_id = ${referredId}::uuid or referrer_id = any(${uuidArray(referrerIds)}::uuid[])
            order by referred_id for update`;
          const g = (gRows as Record<string, unknown>[]).find((r) => String(r.referred_id) === referredId);
          // Every account row the decision may touch in ONE id order, before the friend row is
          // read — the order mergeUsers' repoint and deleteUser's `set null` take referred_by
          // targets in. Taking the friend ahead of the set would put a users lock out of it
          // (#1390). Anything the grown `needed` names is re-tried on a wider `accounts` anyway.
          await sp`select id from users where id = any(${uuidArray([...accounts])}::uuid[]) order by id for update`;
          const fRows = await sp`
            select referred_by::text, referred_at from users where id = ${referredId}::uuid for update`;
          const f = fRows[0] as Record<string, unknown> | undefined;
          if (f === undefined) {
            // The friend merged while the gate waited on its locks — follow the person it moved to;
            // a row that was DELETED has no entry and the decision below answers for null.
            const into = (await sp`select into_id::text as into from merged_users where from_id = ${referredId}::uuid`)[0]?.into;
            if (typeof into === "string") {
              referredId = into;
              accounts.clear();
              accounts.add(into);
              throw new ReferralRetry();
            }
          }
          const needed = new Set<string>([referredId]);
          if (typeof f?.referred_by === "string") needed.add(f.referred_by as string);
          if (g !== undefined) needed.add(String(g.referrer_id));
          if (![...needed].every((id) => accounts.has(id))) {
            for (const id of needed) accounts.add(id);
            throw new ReferralRetry();
          }
          const referrer: Record<string, FreeDaysState> = {};
          for (const id of needed) {
            const state = await lockFreeDays(sp, id);
            if (state !== null) referrer[id] = state;
          }
          const refunded = event.kind === "payment"
            ? (await sp`select 1 from referral_refunds where transaction_id = ${event.transactionId}`).length > 0
            : false;
          const subscriptionTaken = event.kind === "payment" && event.originalTransactionId !== ""
            ? (await sp`select 1 from referral_grants where original_transaction_id = ${event.originalTransactionId}`).length > 0
            : false;
          const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
          const view: ReferralRewardView = {
            friend: f === undefined ? null : {
              referredBy: (f.referred_by as string | null) ?? null,
              referredAtMs: f.referred_at == null ? null : new Date(f.referred_at as string).getTime(),
            },
            grant: g === undefined ? null : {
              referrerId: String(g.referrer_id), eventAt: iso(g.event_at)!, days: num(g.days),
              transactionId: String(g.transaction_id), originalTransactionId: String(g.original_transaction_id),
              revokedAt: iso(g.revoked_at), bucket: g.bucket as "bonus" | "banked",
            },
            refunded, subscriptionTaken, referrer, now: now(),
          };
          const d = decideReferralReward(view, event);
          const w = d.writes;
          if (w.refund !== null) {
            await sp`insert into referral_refunds (transaction_id, referred_id, at)
              values (${w.refund.transactionId}, ${referredId}::uuid, ${new Date(w.refund.at)})
              on conflict do nothing`;
          }
          // A grant row that did not land — another friend's payment claimed this subscription's
          // original first — means the reward is not written either: what the single-statement
          // version answered with its empty `returning`, the gate still lets collide across friends.
          let landed = true;
          if (w.grant?.kind === "insert-void") {
            await sp`insert into referral_grants (referred_id, referrer_id, event_at, days, transaction_id, revoked_at)
              values (${referredId}::uuid, ${w.grant.referrerId}::uuid, ${new Date(w.grant.eventAt)}, 0,
                      ${w.grant.transactionId}, ${new Date(w.grant.revokedAt)}) on conflict do nothing`;
          } else if (w.grant?.kind === "insert-live") {
            const ins = await sp`insert into referral_grants
              (referred_id, referrer_id, event_at, days, transaction_id, original_transaction_id, bucket)
              values (${referredId}::uuid, ${w.grant.referrerId}::uuid, ${new Date(w.grant.eventAt)}, ${w.grant.days}::int,
                      ${w.grant.transactionId}, ${w.grant.originalTransactionId}, ${w.grant.bucket})
              on conflict do nothing returning referred_id`;
            landed = ins.length > 0;
          } else if (w.grant?.kind === "resize") {
            await sp`update referral_grants g set resized_from = g.days, days = ${w.grant.days}::int,
              event_at = ${new Date(w.grant.eventAt)}, transaction_id = ${w.grant.transactionId}
              where g.referred_id = ${referredId}::uuid and g.revoked_at is null`;
          } else if (w.grant?.kind === "revoke") {
            await sp`update referral_grants set revoked_at = ${new Date(w.grant.revokedAt)}
              where referred_id = ${referredId}::uuid and revoked_at is null`;
          }
          if (landed && w.relabelBanked && w.grant?.kind === "insert-live") {
            // The banked days folded into the dated week — their grants live in it now.
            await sp`update referral_grants o set bucket = 'bonus'
              where o.referrer_id = ${w.grant.referrerId}::uuid and o.bucket = 'banked' and o.revoked_at is null`;
          }
          if (landed && w.freeDays !== null) await writeFreeDays(sp, w.freeDays.accountId, w.freeDays.state);
          return { applied: landed && d.applied };
        }));
      } catch (e) {
        if (!(e instanceof ReferralRetry)) throw e;
        if (attempt >= REFERRAL_LOCK_ATTEMPTS - 1) {
          throw new Error(`deliverReferralReward: ${event.kind} — the referral's accounts changed under the gate`);
        }
        continue;
      }
      return settled.applied;
    }
  };

  const insertMcpTokens = async (tx: TransactionSQL, userId: string, connectionId: string, t: McpTokenPair): Promise<void> => {
    await tx`insert into mcp_tokens (token_hash, connection_id, user_id, kind, expires_at) values
      (${t.accessHash}, ${connectionId}, ${userId}, 'access', ${new Date(t.accessExpiresAt)}),
      (${t.refreshHash}, ${connectionId}, ${userId}, 'refresh', ${new Date(t.refreshExpiresAt)})`;
  };

  /**
   * The account's declared restrictions, for `toMeal` — `healthScore` personalises its satfat and
   * salt parts off them (#118). One indexed read per store call; the scoped wrapper already
   * declared this user, so the row is visible inside the transaction.
   */
  const restrictionsOf = async (userId: string): Promise<string[]> => {
    const rows = await sql`select restrictions from users where id = ${userId}`;
    return (rows[0]?.restrictions ?? []) as string[];
  };

  /**
   * The one meal write (#2695). A write that touches the numbers bumps `version`; with `ifVersion` it also lands only at
   * that version, so a read-merge-write that lost a race gets "conflict" instead of overwriting.
   */
  const writeMeal = async (
    userId: string, mealId: string, patch: MealPatch, ifVersion: number | null,
  ): Promise<MealRecord | "conflict" | null> => {
    if (!UUID.test(mealId)) return null;
    const entries = Object.keys(MEAL_COLUMNS)
      .filter((k) => (patch as Record<string, unknown>)[k] !== undefined)
      .map((k) => [MEAL_COLUMNS[k]!, (patch as Record<string, unknown>)[k]] as const);
    // Only a write that changes the numbers moves the version: a redate, a focus or a question
    // must not turn the edit that read the meal before it into a "conflict".
    const sets = [
      ...entries.map(([c], i) => `${c} = $${i + 3}`),
      ...(entries.some(([c]) => NUMBER_COLUMNS.has(c)) ? ["version = version + 1"] : []),
    ];
    const guard = ifVersion === null ? "" : ` and version = $${entries.length + 3}`;
    let landed = true;
    if (sets.length > 0) {
      // Values bound as-is: Postgres types each parameter from its column, so no `::jsonb` and no `JSON.stringify` (which stored text).
      landed = (await sql.unsafe(
        `update meals set ${sets.join(", ")} where id = $1 and user_id = $2${guard} returning id`,
        [mealId, userId, ...entries.map(([, v]) => v), ...(ifVersion === null ? [] : [ifVersion])],
      )).length > 0;
    }
    const rows = await sql`select * from meals where id = ${mealId} and user_id = ${userId}`;
    if (rows.length === 0) return null;
    if (!landed || (sets.length === 0 && ifVersion !== null && num(rows[0].version) !== ifVersion)) return "conflict";
    return toMeal(rows[0], await restrictionsOf(userId));
  };

  // THE MIGRATION RUNS UNSCOPED, ON A CONNECTION THAT IS THEN THROWN AWAY.
  //
  // The DDL itself is indifferent to row security, but the BACKFILLS are not: the blocks below
  // carry `update` statements that repair old rows, and on a database that already has the policies
  // — which is every database from the second boot onwards — an undeclared `update` matches nothing
  // and reports success. A migration that silently touches zero rows is the exact failure this
  // repository has been bitten by before, and it would be invisible until somebody read the data.
  //
  // Its own connection, ended in the `finally`, rather than a pooled one: the setting is
  // session-level, so anything that inherited this connection afterwards would inherit the escape
  // with it. Closing it is what makes that impossible even if the migration throws.
  const migrator = new SQL(databaseUrl, { max: 1 });
  try {
    // TWO REPLICAS CAN BOOT AT ONCE — a rolling deploy starts the new container before the old
    // one is gone — and `create … if not exists` is not race-proof: two sessions building the
    // same type or index can both pass the existence check and one fails inside `pg_type`. The
    // loser waits on this lock instead, which is taken BEFORE lock_timeout so the wait itself
    // cannot be cut short; the holder's DDL below is what is bounded.
    await migrator`select pg_advisory_lock(${ADVISORY_CLASS}, ${MIGRATION_LOCK_KEY})`;
    await migrator`select set_config('app.unscoped', 'on', false)`;
    // FAIL FAST RATHER THAN QUEUE. The policy DDL is `alter table … enable/force row level
    // security` plus a `drop`/`create policy` per table, and each takes ACCESS EXCLUSIVE -- where
    // the rest of this schema is `create … if not exists`, which takes nothing on an object that
    // is already there. A queued ACCESS EXCLUSIVE request also blocks every lock request behind
    // it, so a deploy landing while the nightly `pg_dump` holds ACCESS SHARE would stall reads and
    // writes on all fourteen tables for the length of the dump. With a timeout the migration
    // errors instead, the container exits, and `restart: unless-stopped` brings it back to try
    // again -- a bounded stall and a loud log in place of an unbounded silent one.
    await migrator`select set_config('lock_timeout', '5s', false)`;
    await migrator.unsafe(SCHEMA);
    await migrator.unsafe(DROP_SUBSCRIBERS);
  } finally {
    // Unlocked explicitly rather than left for `end()`: the session-level lock would go either
    // way, but a failure here should still not reach the caller as the migration's error.
    await migrator`select pg_advisory_unlock(${ADVISORY_CLASS}, ${MIGRATION_LOCK_KEY})`.catch(() => {});
    await migrator.end();
  }

  // IS THE SECOND LOCK ACTUALLY LOCKED? A superuser — and a role with BYPASSRLS — reads and writes
  // every row whatever a policy says, so on such a connection the DDL above is decorative and
  // nothing in the running product would ever say so. This is the one place that can tell: the
  // development stack is handled (`src/scripts/db.sh` gives the database to a plain `eait_app`),
  // and the deployed one is configured outside this repository.
  //
  // SAID, NOT REFUSED. The server ran for months with no policies at all, and an inert second lock
  // is not a reason to refuse to start and take the product down on a deploy — it is a reason for
  // the line to be in the log of every boot until somebody fixes the role.
  // EVERY role this one is a member of, not just its own attributes. `BYPASSRLS` is inherited
  // through `grant <role> to eait_app`, so asking only about `rolname = current_user` would stay
  // silent in exactly the case this check exists for -- a managed host, or one well-meant `grant`
  // on the box, leaving all fourteen policies inert with nothing in the log.
  const [rls] = await pool`
    select bool_or(rolsuper or rolbypassrls) as bypasses, current_user as rolname
    from pg_roles where pg_has_role(current_user, oid, 'usage')`;
  if (rls?.bypasses) {
    console.error(
      `[eait] row-level security is INERT: this connection is ${rls.rolname}, which bypasses it ` +
      `(superuser or BYPASSRLS). The per-user policies are applied but can refuse nothing. ` +
      `Connect as an ordinary role that owns the database.`,
    );
  }

  const sessionTtlMs = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const now = opts.now ?? Date.now;

  /**
   * ONE STATEMENT INSIDE A SCOPED CALL THAT IS GLOBAL BY DEFINITION.
   *
   * Almost nothing needs this: a method that belongs to no account says so in `SCOPE` and is
   * wrapped unscoped from the start. This is for the other shape — a method that IS one user's
   * (`issueToken` is) and carries one statement that is not (its sweep of the whole `tokens`
   * table). Scoped, that sweep would only ever clear the minting user's own rows, and the table
   * would grow forever on everybody who never comes back — which is the exact thing it exists to
   * prevent.
   *
   * Restored in a `finally`, and restored rather than left on, so the escape lasts one statement
   * instead of the rest of the transaction.
   */
  const unscoped = async <T>(body: () => Promise<T>): Promise<T> => {
    const conn = active.getStore();
    // REFUSED, not run anyway. Off a transaction there is nothing to set the escape on, so the
    // body would go to the pool declaring neither a user nor the escape -- every policy refuses,
    // the sweep deletes nothing, and it all reports success. That is the exact silent denial this
    // design exists to make loud, so it is an error rather than a quiet zero. Every caller today
    // reaches here through the wrapper, which always opens one; this is for the next one.
    if (!conn) {
      throw new Error("[eait] unscoped() called outside a store transaction: nothing would be declared");
    }
    // The PREVIOUS value, not `off`. A method that is itself "unscoped" reaches here through a
    // helper -- `pruneExpiredTokens` does, via `prune` -- and restoring `off` would leave the rest
    // of ITS transaction scoped to a user it never declared, which matches nothing and reports
    // success. That is the silent-denial failure these policies exist to make loud, arriving by
    // the back door.
    const before = await conn`select coalesce(current_setting('app.unscoped', true), '') as v`;
    const previous = String(before[0]?.v ?? "");
    await conn`select set_config('app.unscoped', 'on', true)`;
    try {
      return await body();
    } finally {
      // SWALLOWED, DELIBERATELY, and only here. If `body()` failed with a Postgres error the
      // transaction is already aborted, so this restore throws `25P02` on its way out -- and a
      // `finally` that throws REPLACES the pending exception, so the deadlock or lock timeout that
      // actually happened would reach the caller and the log as "current transaction is aborted".
      // On that path the setting dies with the transaction anyway, so there is nothing to restore.
      try {
        await conn`select set_config('app.unscoped', ${previous}, true)`;
      } catch { /* the transaction is going away; the original error is the one worth having */ }
    }
  };

  /**
   * The prelude every account DELETE takes before its `delete from users` (#1396): the gate,
   * the grant rows the cascade reaches on BOTH foreign keys, then the users rows the delete
   * touches — the account's own AND the friends' — in ONE id order, the order a delivery locks
   * its account set in, so the `set null` cascade never waits mid-delete on a row a gated writer
   * already holds. THE GATE NAMES THE FRIENDS TOO (#1406): two deletes of mutual referrers hold
   * each other's friend row, and gate keys disjoint from {id} cannot order them — the hint read
   * names them unlocked first, the re-read under the lock retries the prelude on the grown set,
   * as mergeUsers does. UNSCOPED where deleteUser is: the policy keys grants on referrer_id, so
   * the scoped read would never see the referred_id half, and the friends are not this account's
   * rows.
   */
  const lockAccountForDelete = async (tx: TransactionSQL, id: string): Promise<void> => {
    const hint = await unscoped(async () => await tx`select id::text as id
      from users where referred_by = ${id}::uuid`);
    const accounts = new Set<string>([id, ...(hint as { id: string }[]).map((r) => r.id)]);
    for (let attempt = 0; ; attempt++) {
      try {
        await tx.savepoint(async (sp) => {
          await lockAccounts(sp, [...accounts]);
          await unscoped(async () => await sp`select referred_id from referral_grants
            where referred_id = ${id}::uuid or referrer_id = ${id}::uuid
            order by referred_id for update`);
          await unscoped(async () => await sp`select id from users
            where id = ${id}::uuid or referred_by = ${id}::uuid order by id for update`);
          const cur = await unscoped(async () => await sp`select id::text as id
            from users where referred_by = ${id}::uuid`);
          const grown = (cur as { id: string }[]).filter((r) => !accounts.has(r.id));
          if (grown.length > 0) {
            for (const r of grown) accounts.add(r.id);
            throw new ReferralRetry();
          }
        });
        break;
      } catch (e) {
        if (!(e instanceof ReferralRetry)) throw e;
        if (attempt >= REFERRAL_LOCK_ATTEMPTS - 1) {
          // No id: this text can surface through the sweep's "First error:" line, which index.ts
          // logs under a counts-only rule (#1408).
          throw new Error("lockAccountForDelete — the referral's accounts changed under the gate");
        }
        continue;
      }
    }
  };

  // ONE unscoped transaction, for a method SCOPE marks "raw": `pool.begin` is the real commit
  // boundary — `inTx` would join a caller's, and a raw method has none to join. `active.run`
  // arms `unscoped()` on THIS transaction's connection.
  const rawTx = async <T>(body: (tx: TransactionSQL) => Promise<T>): Promise<T> =>
    await pool.begin(async (tx) => {
      await tx`select set_config('app.unscoped', 'on', true)`;
      return await active.run(tx, () => body(tx));
    });


  /**
   * Delete every token idle past its lifetime, and say how many.
   *
   * The cutoff is computed here rather than written as `now() - interval` in SQL, so an injected
   * clock governs the sweep as well as the lookup. A test that can move time forward but cannot
   * move it forward for the prune is a test of half the behaviour.
   */
  const prune = async (): Promise<number> => {
    // `coalesce(ttl_ms, …)` rather than one cutoff for the whole table: a row may carry its own
    // lifetime (#407), and a sweep that used the store's would leave a short-lived token in the
    // table for six months after it stopped working.
    //
    // EXPLICITLY UNSCOPED, because `issueToken` reaches here inside ONE user's scope and this
    // sweep is the whole table's. See `unscoped` above for why that is not the same mistake the
    // policies exist to catch.
    const rows = await unscoped(async () => await sql`
      delete from tokens
      where last_used_at + make_interval(secs => coalesce(ttl_ms, ${sessionTtlMs}) / 1000.0)
            <= ${new Date(now())}
      returning token_hash`);
    return rows.length;
  };

  // THE ELECTION'S CONNECTION. Dedicated rather than pooled — the advisory lock is
  // session-scoped, so it must sit on a connection nothing else borrows — and lazy: a store that
  // is only ever asked for data pays no connection for a lock it never contests. Held outside
  // `methods` so `close` can end it without going through a wrapped method.
  let elector: SQL | null = null;
  let leaderHeld = false;
  const electorSql = (): SQL => (elector ??= new SQL(databaseUrl, { max: 1 }));
  // `pool.listen` opens its own dedicated connection; ended here by `close` before the pool.
  const listening = new Set<SQL.ListenSubscription>();

  // THE FOOD INDEX (#615): the table's matcher rows in memory, so `foodCandidates` costs a Map
  // lookup instead of a `~* all(...)` round-trip per item. Built at boot (the call right before
  // the store returns) and rebuilt by `refreshFoodIndex`; `putFoodRefs` upserts into it so a
  // snapshot load is live the moment it lands.
  let foodIndex = buildFoodIndex([]);

  // Declared before the store object so the prompt sync below can be the LAST thing this
  // function does — and wrapped before that, so the sync goes through a scoped store like
  // every other caller rather than around it.
  const methods: Store = {
    async upsertDeviceUser(deviceId, lang: Lang) {
      const found = await sql`select id from users where device_id = ${deviceId}`;
      let userId: string;
      let created = false;
      if (found.length > 0) {
        userId = String(found[0].id);
      } else {
        const id = crypto.randomUUID();
        // `created_at` from the store's clock rather than the column default, for the reason
        // `tokens.last_used_at` takes one: a test that can move time forward cannot move
        // `default now()`, and `pruneAbandonedAccounts` reads this column as its idle floor.
        await sql`insert into users (id, device_id, lang, created_at)
                  values (${id}, ${deviceId}, ${lang}, ${new Date(now())})
                  on conflict (device_id) do nothing`;
        // The conflict branch is a genuine race (two cold starts of the same app), not paranoia:
        // re-reading is what makes the second one return the FIRST one's user rather than throwing.
        const row = await sql`select id from users where device_id = ${deviceId}`;
        userId = String(row[0].id);
        created = userId === id;
      }
      // EVERY device auth, not only the first. `users.device_id` is what this method resolves
      // through and the identity row is what "is anything else still linked" counts, so a users
      // row whose identity insert never landed is an account device auth can open and
      // `removeIdentity` would delete. `on conflict do nothing` makes this a no-op in the healthy
      // case and a repair in the other one.
      await sql`insert into identities (provider, subject, user_id)
                values ('device', ${deviceId}, ${userId})
                on conflict (provider, subject) do nothing`;
      return { userId, created };
    },

    async roleOf(userId) {
      const rows = await sql`select role from users where id = ${userId}`;
      const row = rows[0] as { role: string } | undefined;
      return row ? (row.role === "admin" ? "admin" : "user") : null;
    },

    async setRole(userId, role) {
      // `returning` rather than a count: an id that names no account must answer false rather than
      // succeed silently, because the only caller is a bootstrap reading a UUID somebody typed.
      const rows = await sql`update users set role = ${role} where id = ${userId} returning id`;
      return rows.length > 0;
    },

    async hasAdmin() {
      const rows = await sql`select 1 from users where role = 'admin' limit 1`;
      return rows.length > 0;
    },

    async isStaff(userId) {
      const rows = await sql`select staff from users where id = ${userId}`;
      return (rows[0] as { staff: boolean } | undefined)?.staff === true;
    },

    async setStaff(userId, staff) {
      const rows = await sql`update users set staff = ${staff} where id = ${userId} returning id`;
      return rows.length > 0;
    },

    async staffLangs() {
      const rows = await sql`select distinct lang from users where staff = true`;
      return (rows as { lang: string }[]).map((r) => r.lang);
    },

    async recordConsent(userId, consent) {
      // One statement: `terms_accepted_at` is the FIRST stamp — the routes refuse a call without
      // the consent, and every later sign-in carries it again, so only a null column takes now() —
      // and `marketing_consent_at` only ever moves forward:
      // an unticked box is the absence of a new consent, not a withdrawal of a stored one.
      await sql`update users set
          terms_accepted_at = coalesce(terms_accepted_at, now()),
          marketing_consent_at = case when ${consent.marketing} then now() else marketing_consent_at end
        where id = ${userId}`;
    },

    async pushOffersOf(userId) {
      const rows = await sql`select push_offers_at from users where id = ${userId}`;
      const at = (rows[0] as { push_offers_at: string | Date | null } | undefined)?.push_offers_at ?? null;
      return at === null ? null : new Date(at).toISOString();
    },

    async setPushOffers(userId, on) {
      await sql`update users set push_offers_at = case
          when ${on} then coalesce(push_offers_at, now()) else null end
        where id = ${userId}`;
    },

    async pushOffOf(userId) {
      const rows = await sql`select push_off_at from users where id = ${userId}`;
      const at = (rows[0] as { push_off_at: string | Date | null } | undefined)?.push_off_at ?? null;
      return at === null ? null : new Date(at).toISOString();
    },

    async setPushOff(userId, off) {
      await sql`update users set push_off_at = case
          when ${off} then coalesce(push_off_at, now()) else null end
        where id = ${userId}`;
    },

    async mealRemindersOf(userId) {
      const rows = await sql`select meal_reminders from users where id = ${userId}`;
      // json() also reads a row written as a jsonb STRING before ieat-app#3489 (the old JSON.stringify bind).
      const v = json<unknown>((rows[0] as { meal_reminders: unknown } | undefined)?.meal_reminders ?? null, null);
      if (v !== null && !isMealReminders(v)) console.error(`[eait] meal_reminders for ${userId} is not a MealReminders; read as never saved`);
      return isMealReminders(v) ? v : null;
    },

    async setMealReminders(userId, settings) {
      await sql`update users set meal_reminders = ${settings} where id = ${userId}`;
    },

    async consentOf(userId) {
      const rows = await sql`select terms_accepted_at, marketing_consent_at from users where id = ${userId}`;
      const row = rows[0] as { terms_accepted_at: string | null; marketing_consent_at: string | null } | undefined;
      if (!row) return null;
      return {
        termsAcceptedAt: row.terms_accepted_at === null ? null : new Date(row.terms_accepted_at).toISOString(),
        marketingConsentAt: row.marketing_consent_at === null ? null : new Date(row.marketing_consent_at).toISOString(),
      };
    },

    async createUser(lang: Lang) {
      const id = crypto.randomUUID();
      // `created_at` from the store's clock, same as `upsertDeviceUser` above.
      await sql`insert into users (id, lang, created_at) values (${id}, ${lang}, ${new Date(now())})`;
      return id;
    },

    async issueToken(userId, ttlMs, parentToken) {
      const token = newSessionToken();
      const at = new Date(now());
      await sql`insert into tokens (token_hash, user_id, created_at, last_used_at, ttl_ms, parent_hash)
                values (${await hashToken(token)}, ${userId}, ${at}, ${at}, ${ttlMs ?? null},
                        ${parentToken === undefined ? null : await hashToken(parentToken)})`;
      // Minting is rare — a first launch, a sign-in, a 401 recovery — so this is the one write path
      // that can afford to sweep, and it means the table stays bounded without a scheduler.
      //
      // LAST, DELIBERATELY. Inside the per-call transaction the wrapper opens, the row locks this
      // takes on other accounts' expired rows are held until COMMIT, where an autocommit statement
      // released them at once. Keeping it last makes that window the commit itself. Giving the
      // sweep its OWN connection would shorten it further and was rejected: a method that holds one
      // pooled connection while waiting for a second deadlocks the whole pool at saturation, which
      // is a worse failure than brief contention over rows that are already expired.
      await prune();
      return token;
    },

    async userIdForToken(token) {
      const hash = await hashToken(token);
      const at = now();
      // The idle cutoff is in the WHERE clause rather than checked after the fact. A row that is
      // past it must be indistinguishable from a row that does not exist — including in how long
      // the answer takes — and one query with one predicate is the only version of that which
      // cannot drift.
      const rows = await sql`
        select user_id, last_used_at, ttl_ms from tokens
        where token_hash = ${hash}
          and last_used_at + make_interval(secs => coalesce(ttl_ms, ${sessionTtlMs}) / 1000.0)
              > ${new Date(at)}`;
      if (rows.length === 0) return null;

      // Slide the deadline, but only once the stored value is genuinely stale. Writing on every
      // authenticated request would put an UPDATE on the read path of every screen in the app for
      // no additional security — see `sessionRefreshAfterMs`.
      //
      // The interval is an eighth of THIS ROW's lifetime. An eighth of the store's would never come
      // around inside a short-lived token's life, so such a token would expire mid-use however
      // often it was presented.
      const lastUsed = new Date(rows[0].last_used_at as string).getTime();
      const ttl = rows[0].ttl_ms === null ? sessionTtlMs : Number(rows[0].ttl_ms);
      if (at - lastUsed >= sessionRefreshAfterMs(ttl)) {
        await sql`update tokens set last_used_at = ${new Date(at)} where token_hash = ${hash}`;
      }
      return String(rows[0].user_id);
    },

    async pruneExpiredTokens() {
      return prune();
    },

    async revokeToken(token) {
      await sql`delete from tokens where token_hash = ${await hashToken(token)}`;
    },

    async userIdForIdentity(provider, subject) {
      const rows = await sql`
        select user_id from identities where provider = ${provider} and subject = ${subject}`;
      return rows.length > 0 ? String(rows[0].user_id) : null;
    },

    async identityFor(provider, subject) {
      const rows = await sql`
        select user_id, linked_at, email from identities
        where provider = ${provider} and subject = ${subject}`;
      if (rows.length === 0) return null;
      return {
        userId: String(rows[0].user_id),
        linkedAt: new Date(rows[0].linked_at as string).toISOString(),
        email: (rows[0].email as string | null) ?? null,
      };
    },

    async addIdentity(userId, provider, subject) {
      // `do nothing` then re-read, rather than upsert: a conflict here means the identity belongs
      // to a DIFFERENT account, and silently repointing it would hand one person another's diary.
      await sql`insert into identities (provider, subject, user_id)
                values (${provider}, ${subject}, ${userId})
                on conflict (provider, subject) do nothing`;
      // THE READ-BACK IS UNSCOPED, because the row it has to find belongs to somebody else. That
      // is the entire case this method exists for, and scoped it is the one case that cannot work:
      // the policy hides the conflicting row, the result is empty, and the refusal below became a
      // `TypeError` on `rows[0]` -- an opaque 500 where a domain error was owed, and a divergence
      // from `store.memory.ts`, which refuses properly.
      const rows = await unscoped(async () => await sql`
        select user_id from identities where provider = ${provider} and subject = ${subject}`);
      if (String(rows[0]?.user_id) !== userId) {
        throw new Error("identity already linked to another account");
      }
    },

    async moveIdentity(userId, provider, subject) {
      // `SCOPE: "unscoped"`, and the reason is the whole point of the method: the row it moves
      // belongs to the OTHER account until the update lands, so a transaction that declared this
      // user would be shown no row, insert a second one, and hit the primary key. Like
      // `mergeUsers`, this spans two accounts and therefore names neither.
      return await inTx(async (tx) => {
        // The account taking the identity, locked first — the same lock `removeIdentity` takes, so
        // the two serialise against each other and against a sign-in linking a second provider.
        await tx`select 1 from users where id = ${userId} for update`;
        const [held] = await tx`
          select user_id from identities
          where provider = ${provider} and subject = ${subject} for update`;
        if (held === undefined) {
          await tx`insert into identities (provider, subject, user_id)
                   values (${provider}, ${subject}, ${userId})`;
          return "linked";
        }
        if (String(held.user_id) === userId) return "linked";
        await tx`update identities set user_id = ${userId}, linked_at = now()
                 where provider = ${provider} and subject = ${subject}`;
        return "moved";
      });
    },

    async setIdentityEmail(userId, provider, subject, email) {
      // `user_id` in the WHERE, not checked after a read: the scope is what makes this safe, and a
      // row that belongs to another account simply matches nothing.
      await sql`update identities set email = ${email}
                where provider = ${provider} and subject = ${subject} and user_id = ${userId}`;
    },

    async removeIdentity(userId, provider, subject) {
      // One transaction, for the reason `mergeUsers` has one: the removal and the "was that the
      // last way in" test are a single decision, and a delivery that interleaves between them
      // deletes an account somebody can still reach.
      return await inTx(async (tx) => {
        // The account-deletion prelude first — the `not exists` delete below fires the same
        // `set null` cascade deleteUser's does, with no gate a delivery shares (#1396).
        await lockAccountForDelete(tx, userId);
        // The account row, LOCKED, before anything is read or written.
        //
        // The transaction this call runs in is READ COMMITTED, where every statement takes a fresh
        // snapshot and another
        // transaction's uncommitted delete is still visible. Without this line the `not exists`
        // below sees a row a concurrent removal has already deleted, both removals conclude
        // something is still linked, and the account survives with no identity on it — which no
        // login path can reach and no deletion path can erase. `for update` also conflicts with
        // the `for key share` an `insert into identities` takes, so a sign-in linking a second
        // provider cannot land inside this either.
        await tx`select 1 from users where id = ${userId} for update`;

        // `user_id` is in the WHERE clause, not merely assumed: the primary key is
        // `(provider, subject)`, so without it this is a delete keyed on an argument that arrived
        // in a message rather than in a session.
        const removed = await tx`
          delete from identities
          where provider = ${provider} and subject = ${subject} and user_id = ${userId}
          returning subject`;
        if (removed.length === 0) return "not-found";

        // Only now, and only when something was actually removed. An account may hold no
        // identities for a moment, and deleting on that alone would erase it.
        //
        // WAYS IN, not rows: `signsIn` says which providers can mint a session, and a `telegram`
        // row cannot. Left counting rows, this kept alive an account whose only remaining identity
        // was a transport — unreachable by every login path and by this deletion path too.
        const deleted = await tx`
          delete from users u
          where u.id = ${userId}
            and not exists (
              select 1 from identities
              where user_id = ${userId} and provider = any(${SIGN_IN_PROVIDERS}::text[])
            )
          returning id`;
        return deleted.length > 0 ? "account-deleted" : "removed";
      });
    },

    async revokeBrowserSession(userId, token) {
      const parent = await hashToken(token);
      // Three rows of one browser, and no fourth:
      //  - the cookie's own token — the session itself;
      //  - every bearer minted FROM it, known by the parent hash written at the mint;
      //  - this account's bearers with a browser lifetime and no parent — minted before the link
      //    existed. Only browser bearers carry `ttl_ms` at all, and losing one is invisible: its
      //    tab re-mints from its cookie on the next 401, writes included, while the cookie lives.
      //    Keeping them instead would be a live credential "sign out of this browser" failed to end.
      await sql`delete from tokens
                where user_id = ${userId}
                  and (token_hash = ${parent}
                       or parent_hash = ${parent}
                       or (ttl_ms is not null and parent_hash is null))`;
    },

    async revokeTokensFor(userId) {
      await sql`delete from tokens where user_id = ${userId}`;
    },

    async listIdentities(userId) {
      const rows = await sql`
        select provider, linked_at from identities where user_id = ${userId} order by linked_at asc`;
      return rows.map((r: Record<string, unknown>) => ({
        provider: String(r.provider) as Provider,
        linkedAt: new Date(r.linked_at as string).toISOString(),
      }));
    },

    async adminListUsers({ q, limit, cursor, today, from, to, channel }) {
      const bounded = Math.min(Math.max(1, Math.trunc(limit)), ADMIN_USER_PAGE_MAX);

      // ── THE FILTER, AND WHY IT IS TWO EXACT MATCHES ────────────────────────────────────────
      //
      // An address is compared folded and WHOLE; an id is matched by PREFIX. Neither is a
      // `like '%…%'`, which is a sequential scan of every account on the box that also serves the
      // app — and neither question the admin actually asks needs one.
      //
      // A `q` that is neither shape matches NOTHING. Falling through to an unfiltered list would
      // turn a typo in a support ticket into a dump of the user table.
      const needle = (q ?? "").trim();
      const isId = UUID.test(needle);
      const isPrefix = needle !== "" && !isId && /^[0-9a-f-]{4,36}$/i.test(needle);
      const filtered = needle !== "";
      if (filtered && !isId && !isPrefix && !needle.includes("@")) return { rows: [], nextCursor: null };

      // The cursor is `(created_at, id)` — a KEYSET, never an offset. An offset pages wrong the
      // moment a row is inserted mid-walk, and on this table that is somebody signing up.
      const at = cursor === undefined ? null : cursor.slice(0, cursor.lastIndexOf("~"));
      const afterId = cursor === undefined ? null : cursor.slice(cursor.lastIndexOf("~") + 1);
      if (cursor !== undefined && (at === "" || afterId === "" || !UUID.test(afterId!))) {
        return { rows: [], nextCursor: null };
      }

      // The search predicate is COMPOSED before the statement rather than sent as one permanent
      // OR: in a single static OR Postgres could not use the users primary key for an exact id,
      // because the same parse tree also carried the prefix and email shapes. An exact id is the
      // support lookup this method serves most often; it must be one primary-key seek, not a scan
      // of every account on a host whose other work is already competing for CPU.
      const match = !filtered ? sql`true`
        : isId ? sql`u.id = ${needle}::uuid`
          : isPrefix ? sql`u.id::text like ${needle.toLowerCase() + "%"}`
            : sql`exists (select 1 from identities i
                          where i.user_id = u.id and lower(i.email) = ${needle.toLowerCase()})`;

      // One statement and one round trip. The five sub-selects are each an index seek on a column
      // that already has an index (`identities_user_idx`, `analyses_user_date_idx`, the tokens
      // primary key's table) — the alternative is a query per row, which is what makes an admin
      // list slow enough that somebody eventually adds a cache to it.
      const rows = await sql`
        select u.id, u.created_at, u.onboarded_at, u.free_analyses, u.staff, u.push_daily_max, (u.push_offers_at is not null) as push_offers,
               u.entitlement_expires_at, u.entitlement_lifetime_product_id,
               u.entitlement_product_id, u.entitlement_event_at, u.entitlement_trial, u.entitlement_sandbox, u.bonus_until, u.referral_banked_days,
               u.channel, u.channel_first,
               (select array_agg(i.provider order by i.linked_at asc)
                  from identities i where i.user_id = u.id) as providers,
               (select i.email from identities i
                 where i.user_id = u.id and i.email is not null
                 order by i.linked_at asc limit 1) as email,
               (select max(t.last_used_at) from tokens t where t.user_id = u.id) as last_seen,
               (select count(*) from analyses a where a.user_id = u.id) as spent,
               (select count(*) from analyses a
                 where a.user_id = u.id and a.date = ${today}) as today
          from users u
         where (${match})
           and (${from == null} or u.created_at >= ${from ?? null})
           and (${to == null} or u.created_at <= ${to ?? null})
           and (${channel === undefined} or u.channel is not distinct from ${channel === "unknown" ? null : channel ?? null})
           and (${cursor === undefined}
                or (u.created_at, u.id::text) < (${at}::timestamptz, ${afterId}))
         order by u.created_at desc, u.id desc
         limit ${bounded + 1}`;

      const page = rows.slice(0, bounded);
      const more = rows.length > bounded;
      const last = page[page.length - 1] as Record<string, unknown> | undefined;
      return {
        rows: page.map((r: Record<string, unknown>): AdminUserRow => ({
          userId: String(r.id),
          createdAt: new Date(r.created_at as string).toISOString(),
          onboardedAt: r.onboarded_at === null ? null : new Date(r.onboarded_at as string).toISOString(),
          providers: ((r.providers as string[] | null) ?? []).map((x) => x as Provider),
          email: r.email === null ? null : String(r.email),
          // Null when nothing has ever been written: `entitlement_event_at` is the record's
          // existence marker, exactly as `getEntitlement` reads it.
          entitlement: r.entitlement_event_at === null ? null : {
            expiresAt: r.entitlement_expires_at === null ? null
              : new Date(r.entitlement_expires_at as string).toISOString(),
            lifetimeProductId: r.entitlement_lifetime_product_id === null ? null
              : String(r.entitlement_lifetime_product_id),
            productId: String(r.entitlement_product_id ?? ""),
            eventAt: new Date(r.entitlement_event_at as string).toISOString(),
            trial: r.entitlement_trial === true,
            ...(r.entitlement_sandbox === true ? { sandbox: true } : {}),
          },
          bonusUntil: r.bonus_until === null ? null : new Date(r.bonus_until as string).toISOString(),
          bankedDays: num(r.referral_banked_days),
          freeAnalyses: r.free_analyses === null || r.free_analyses === undefined
            ? null : num(r.free_analyses),
          analysesToday: num(r.today),
          spent: num(r.spent),
          lastSeen: r.last_seen === null ? null : new Date(r.last_seen as string).toISOString(),
          staff: r.staff === true,
          pushDailyMax: r.push_daily_max === null || r.push_daily_max === undefined ? null : num(r.push_daily_max),
          pushOffers: r.push_offers === true,
          channel: parseChannel(r.channel),
          channelFirst: parseChannel(r.channel_first),
        })),
        nextCursor: more && last
          ? `${new Date(last.created_at as string).toISOString()}~${String(last.id)}`
          : null,
      };
    },

    async identitySubject(userId, provider) {
      const rows = await sql`
        select subject from identities where user_id = ${userId} and provider = ${provider}`;
      return rows.length > 0 ? String(rows[0].subject) : null;
    },

    async adminMetrics({ days, from: fromAt, to: toAt, today, timezone }) {
      // EVERY column this reports on is a day, so the window resolves to instance-zone days first:
      // `days` is the old calendar ask — N days ending today — while `from`/`to` (#2776) are the
      // range control's instants, each landing on the day it belongs to in the instance's zone.
      // `to` covers its WHOLE day: the instant 00:00:00.000 of a day is still inside it.
      let from: string;
      let toDay: string;
      if (fromAt !== undefined || toAt !== undefined) {
        toDay = toAt == null ? today : localDate(timezone, toAt);
        const fromDay = fromAt == null ? dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1)
          : localDate(timezone, fromAt);
        // A range whose bounds meet no day — From after To — is an empty ask, not an error.
        if (fromDay > toDay) {
          return {
            days: [], d1: { eligible: 0, returned: 0 }, d7: { eligible: 0, returned: 0 },
            latency: { n: 0, queue: { p50: null, p95: null }, firstItem: { p50: null, p95: null }, total: { p50: null, p95: null } },
          };
        }
        // Capped like `days` is: the newest days of what was asked for, never more than the bound.
        from = fromDay < dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1)
          ? dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1) : fromDay;
      } else {
        const window = Math.min(Math.max(1, Math.trunc(days ?? 30)), ADMIN_METRICS_MAX_DAYS);
        from = dateMinus(today, window - 1);
        toDay = today;
      }
      const dates: string[] = [];
      for (let d = from; d <= toDay; d = dateMinus(d, -1)) dates.push(d);
      // The retention cohort still asks "had its nth day BY TODAY" — a window that ends in the
      // past counts returns against the day the window ended on, not against now.
      const refDay = toDay < today ? toDay : today;

      // `at time zone` turns the instant into the INSTANCE's calendar day, which is the calendar
      // `analyses.date` is already written on. Counting signups by their UTC date and analyses by
      // their local one puts the two columns of one row on different days, and the gap shows up
      // only as a row that does not add up, in the hours either side of midnight.
      // AWAITED TOGETHER, RUN ONE AFTER ANOTHER. `sql` is the transaction this call opened, and one
      // connection runs one statement at a time, so this is the sum of the queries and not the max
      // of them — it was the max before the policies, when `sql` was the pool. Kept as it is: the
      // alternative is a method that holds its own connection while acquiring five more, which at
      // saturation is the pool deadlock this file already refuses elsewhere, bought for an admin
      // page nobody loads in a loop.
      const [signups, activations, spent] = await Promise.all([
        sql`select (created_at at time zone ${timezone})::date::text as d, count(*)::int as n
              from users
             where (created_at at time zone ${timezone})::date >= ${from}::date
               and (created_at at time zone ${timezone})::date <= ${toDay}::date
             group by 1`,
        sql`select (onboarded_at at time zone ${timezone})::date::text as d, count(*)::int as n
              from users
             where onboarded_at is not null
               and (onboarded_at at time zone ${timezone})::date >= ${from}::date
               and (onboarded_at at time zone ${timezone})::date <= ${toDay}::date
             group by 1`,
        // Both scopes: a typed meal costs money and the global cap counts it.
        sql`select date as d, count(*)::int as n, sum(cost_usd) as cost,
                   count(*) filter (where cost_usd is null or unpriced_calls > 0)::int as unpriced
              from analyses where date >= ${from} and date <= ${toDay}
             group by 1`,
      ]);

      const by = (rows: { d: unknown; n: unknown }[]) =>
        new Map(rows.map((r) => [String(r.d), num(r.n)]));
      const signupsBy = by(signups as never);
      const activationsBy = by(activations as never);
      const spentBy = by(spent as never);
      const pricedBy = new Map((spent as unknown as { d: unknown; cost: unknown; unpriced: unknown }[])
        .map((r) => [String(r.d), { cost: r.cost === null ? null : Number(r.cost), unpriced: num(r.unpriced) }]));

      /**
       * How many accounts could have come back on their nth day, and how many did.
       *
       * `eligible` excludes anybody whose nth day has not arrived — counting yesterday's signups as
       * people who did not return is what drags a retention number down as a product grows, and it
       * is the most common way one is reported wrong.
       */
      const cohort = async (n: number): Promise<{ eligible: number; returned: number }> => {
        const rows = await sql`
          select count(*)::int as eligible,
                 count(*) filter (where exists (
                   select 1 from analyses a
                    where a.user_id = u.id
                      and a.date = (((u.created_at at time zone ${timezone})::date + ${n})::text)
                 ))::int as returned
            from users u
           where (u.created_at at time zone ${timezone})::date >= ${from}::date
             and (u.created_at at time zone ${timezone})::date <= (${refDay}::date - ${n})`;
        return { eligible: num(rows[0]?.eligible), returned: num(rows[0]?.returned) };
      };

      // Sequential, like the three above and for the same reason.
      const [d1, d7] = await Promise.all([cohort(1), cohort(7)]);

      // How fast the photo turn answered, over the same window the days series covers. Nearest-rank
      // percentiles — percentile_disc — so the memory store's version returns the same number.
      const timing = await sql`
        select count(*) filter (where ms_total is not null)::int as n,
               percentile_disc(0.5) within group (order by ms_queue)::double precision as q50,
               percentile_disc(0.95) within group (order by ms_queue)::double precision as q95,
               percentile_disc(0.5) within group (order by ms_first_item)::double precision as f50,
               percentile_disc(0.95) within group (order by ms_first_item)::double precision as f95,
               percentile_disc(0.5) within group (order by ms_total)::double precision as t50,
               percentile_disc(0.95) within group (order by ms_total)::double precision as t95
          from analyses where date >= ${from} and date <= ${toDay}`;
      const t = timing[0]!;
      const leg = (p50: unknown, p95: unknown) =>
        ({ p50: p50 === null ? null : num(p50), p95: p95 === null ? null : num(p95) });
      const latency = {
        n: num(t.n),
        queue: leg(t.q50, t.q95),
        firstItem: leg(t.f50, t.f95),
        total: leg(t.t50, t.t95),
      };

      return {
        // EVERY DAY GETS A ROW, including the empty ones. A `group by` produces no row for a day
        // with nothing on it — the trap `AGENTS.md` names about `totalsSince` — and a chart with
        // holes in it is read as a drop rather than as silence.
        days: dates.map((date) => ({
          date,
          signups: signupsBy.get(date) ?? 0,
          activations: activationsBy.get(date) ?? 0,
          analyses: spentBy.get(date) ?? 0,
          costUsd: pricedBy.get(date)?.cost ?? null,
          unpriced: pricedBy.get(date)?.unpriced ?? 0,
        })),
        d1,
        d7,
        latency,
      };
    },

    async emailForUser(userId) {
      const rows = await sql`
        select email from identities
        where user_id = ${userId} and email is not null
        order by linked_at asc limit 1`;
      return (rows[0]?.email as string | undefined) ?? null;
    },

    async mergeUsers(fromUserIdArg, intoUserIdArg, overlay) {
      // Ids arrive as text but the rows compare as uuids: an upper-cased id is the same account —
      // and the grown-set retry below compares stored `::text` values, all lowercase (#1399).
      const fromUserId = fromUserIdArg.toLowerCase(), intoUserId = intoUserIdArg.toLowerCase();
      // One transaction. A half-applied merge leaves meals owned by a user row that is about to be
      // deleted, and `on delete cascade` would then destroy the data this operation exists to save.
      return await inTx(async (tx) => {
        // THE ANONYMOUS ACCOUNT IS LOCKED BEFORE ANYTHING IS READ. Two sign-ins from one session
        // (a double tap, Apple and an email code in parallel) both pass the engine's "is this
        // anonymous" read; the second waits on the locks below, finds the users row deleted, and
        // returns "gone".
        // ONE ADVISORY LOCK PER ACCOUNT, FIRST — BOTH accounts, one hashed order: a referral
        // delivery on a friend of either takes the same keys and must not interleave (the merge
        // repoints `referred_by` and `referrer_id` mid-transaction). A job enqueued after the next
        // statement runs is not in its lock set, and a worker could claim it and charge (job row,
        // then users row) while this holds the users row and wants that job row — a cycle.
        // `chargeAnalysis` with a job takes the same lock first, so the two never interleave on
        // one account.
        //
        // THE GATE NAMES THE REFERRER TOO (#1396). The `referred_by` copy below writes the
        // survivor's row with `from`'s referrer — a foreign-key KEY SHARE on that account's users
        // row — and a merge OF the referrer holds its row while its own repoint wants `from`'s,
        // on gate keys disjoint from {from, into}. Read unlocked first, re-read under the users
        // locks: a referrer that changed between them retries the prelude on the grown set, as
        // `deliverReferralReward`'s savepoint does — `rollback to savepoint` frees the try's
        // locks, and nothing is written before the set settles. NO ROW LOCK on the referrer:
        // the key-share never waits on a writer that gated on the same advisory key.
        const hint = await tx`select referred_by::text as r from users where id = ${fromUserId}::uuid`;
        const accounts = new Set<string>([fromUserId, intoUserId]);
        if (typeof hint[0]?.r === "string") accounts.add(hint[0].r);
        let locked: string[] = [];
        for (let attempt = 0; ; attempt++) {
          try {
            await tx.savepoint(async (sp) => {
              await lockAccounts(sp, [...accounts]);
              // JOB ROWS BEFORE THE USER ROW — `chargeAnalysis` takes `pgboss.job` and then
              // `users`, and a merge that took them the other way round is half of a deadlock
              // (40P01) against a charge made while the anonymous session taps Sign in.
              await sp`select id from pgboss.job where data->>'userId' = ${fromUserId} for update`;
              // The merge can bank a dated reward and relabel its grant rows below. Take those
              // rows before either account row, the order `putEntitlement` takes them in. BOTH
              // directions: the repoint below writes `referred_id` as well as `referrer_id`, and
              // the survivor's `referred_by` update can take a foreign-key key-share on the
              // referrer's users row before the grant repoint runs — a payment holding that
              // grant and wanting that users row is a 40P01. One statement, one referred_id
              // order, like the delivery's own grant lock.
              await lockReferralGrantsFor(sp, [fromUserId, intoUserId], true);
              // BOTH account rows in one id order, before either is read: a shared referrer's
              // delete or repoint takes the same rows in that order, and role order — `from`
              // first, `into` late inside the updates below — could meet it holding the other
              // one (#1390).
              const rows = await sp`select id::text as id from users
                where id = any(${uuidArray([fromUserId, intoUserId])}::uuid[]) order by id for update`;
              locked = (rows as { id: string }[]).map((r) => r.id);
              const cur = await sp`select referred_by::text as r from users where id = ${fromUserId}::uuid`;
              const referrer = cur[0]?.r;
              if (typeof referrer === "string" && !accounts.has(referrer)) {
                accounts.add(referrer);
                throw new ReferralRetry();
              }
            });
            break;
          } catch (e) {
            if (!(e instanceof ReferralRetry)) throw e;
            if (attempt >= REFERRAL_LOCK_ATTEMPTS - 1) {
              throw new Error("mergeUsers: the referral's accounts changed under the gate");
            }
            continue;
          }
        }
        if (!locked.includes(fromUserId)) return "gone" as const;
        // THE TARGET MISSING IS ITS OWN ANSWER (#1343), named before anything is written: the
        // engine resolved `into` a moment ago and a delete landed in between — without it the
        // meals repoint below dies on the foreign key, or the empty-A case falls through to the
        // free-days read and answers "gone", which the caller reads as "the source was already
        // merged". A's rows, paid time and codes all stay put; what the caller does about it is
        // the engine's branch, not this store's.
        if (!locked.includes(intoUserId)) return "into-gone" as const;
        // ANONYMITY IS RE-CHECKED UNDER THE LOCK. The engine read it before the transaction, and an
        // `addIdentity` on this account in between (its insert takes a key-share on this row, so it
        // either committed before the lock above or waits for this transaction to commit and then
        // fails its foreign key against the deleted row) would have its identity dropped by the
        // `delete from identities` below.
        const real = await tx`
          select 1 from identities
          where user_id = ${fromUserId} and provider <> 'device' and provider = any(${SIGN_IN_PROVIDERS}::text[])
          limit 1`;
        if (real.length > 0) return "not-anonymous" as const;
        // The sign-in's profile overlay rides this transaction, so a refused merge overlays nothing.
        if (overlay !== undefined && Object.keys(overlay).length > 0) await applyProfilePatch(intoUserId, overlay);
        const moved = await tx`
          update meals set user_id = ${intoUserId} where user_id = ${fromUserId} returning id`;
        // Table names come from the frozen list, never from a caller.
        for (const [table, rule] of Object.entries(MERGE_TABLES)) {
          if (rule === "moves") await tx.unsafe(`update ${table} set user_id = $1 where user_id = $2`, [intoUserId, fromUserId]);
        }
        await tx`
          update pgboss.job set data = jsonb_set(data, '{userId}', to_jsonb(${intoUserId}::text))
          where data->>'userId' = ${fromUserId}
            and data->>'clientId' not in (select client_id from job_rows where user_id = ${intoUserId})`;
        // A turn the anonymous session sent is replayed by the same phone under the real account. One
        // id claimed on both sides keeps the survivor's; the other goes with the anonymous row.
        await tx`
          update turns set user_id = ${intoUserId} where user_id = ${fromUserId}
            and client_id not in (select client_id from turns where user_id = ${intoUserId})`;
        // A client id claimed on both sides keeps the survivor's row, but not at the price of the
        // settled answer: the phone replays that id and must get the logged outcome if EITHER had one.
        await tx`
          update turns t set outcome = f.outcome from turns f
          where f.user_id = ${fromUserId} and t.user_id = ${intoUserId}
            and f.client_id = t.client_id and t.outcome is null and f.outcome is not null`;
        // Held messages move under the same impossible-collision rule as turns: a client id both
        // sides somehow hold keeps the survivor's row, and the other goes with the anonymous account.
        await tx`
          update held_messages set user_id = ${intoUserId} where user_id = ${fromUserId}
            and client_id not in (select client_id from held_messages where user_id = ${intoUserId})`;
        // A source meal the real account already saved keeps ITS row; the other goes with the account.
        await tx`
          update saved_meals set user_id = ${intoUserId} where user_id = ${fromUserId}
            and source_meal_id not in (select source_meal_id from saved_meals where user_id = ${intoUserId})`;
        // Old rows keep their history through a merge.
        await tx`
          update users set first_verdict_at = coalesce(
            first_verdict_at, (select first_verdict_at from users where id = ${fromUserId}))
          where id = ${intoUserId}`;
        // THE PAID TIER MOVES TOO, and it is the one thing here that is somebody's money. The
        // entitlement lives on the users row, and the row being merged away is deleted below — so
        // without this, an account that BOUGHT is the account that loses the purchase. That is the
        // common direction, not an exotic one: the paywall sells from onboarding and from the
        // camera refusal, both of which happen before anybody signs in.
        //
        // `mergeEntitlements` is the rule, for both stores. `freeDays` decides the merge's free
        // days on the same locked rows: without a live period each bank's unused remainder becomes
        // a date, two dates keep only the later one, and a live period written here banks that date.
        const { [fromUserId]: fromPaid, [intoUserId]: intoPaid } = await lockEntitlements(tx, [fromUserId, intoUserId]);
        const fromFree = await lockFreeDays(tx, fromUserId);
        const intoFree = await lockFreeDays(tx, intoUserId);
        // Both rows were locked `for update` above, so a null here is impossible — "gone" has ONE
        // meaning (the source) now that the target answers for itself (#1343). If it ever fires,
        // the lock order above broke, and that is a bug to hear about, not an answer to give.
        if (fromFree === null || intoFree === null) {
          throw new Error("mergeUsers: a locked account row read back absent");
        }
        const paid = mergeEntitlements(fromPaid ?? null, intoPaid ?? null, now());
        const free = freeDays(intoFree, {
          kind: "merge", other: fromFree, expiresAt: paid?.expiresAt ?? null, at: now(),
        });
        const movedDatedWeek = free.grants === "to-bank";
        if (paid !== null) await writeEntitlement(tx, intoUserId, paid);
        // The admin's grants, which belong to no entitlement and always move.
        await tx`
          update users into_u set
            free_analyses = coalesce(into_u.free_analyses, from_u.free_analyses),
            push_daily_max = coalesce(into_u.push_daily_max, from_u.push_daily_max)
          from users from_u
          where into_u.id = ${intoUserId} and from_u.id = ${fromUserId}`;
        // Where the person came from: the anonymous session's answer fills a gap, or replaces a
        // RevenueCat copy with Apple's own — the rule `putAcquisition` keeps. Matches store.memory.ts.
        await tx`
          update users into_u set
            acq_source = from_u.acq_source, acq_campaign = from_u.acq_campaign,
            acq_adgroup = from_u.acq_adgroup, acq_keyword = from_u.acq_keyword, acq_via = from_u.acq_via
          from users from_u
          where into_u.id = ${intoUserId} and from_u.id = ${fromUserId} and from_u.acq_via is not null
            and (into_u.acq_via is null or (into_u.acq_via = 'revenuecat' and from_u.acq_via = 'adservices'))`;
        // The /start banner's answer (ieat-app#3621): a Decline on either side wins, and a lone
        // answer carries over — a newer Decline in one browser must not lose to an older Accept on
        // the account it signs into. Matches store.memory.ts.
        await tx`
          update users into_u set web_attribution_consent =
            case when into_u.web_attribution_consent is null then from_u.web_attribution_consent
                 else into_u.web_attribution_consent and from_u.web_attribution_consent end
          from users from_u
          where into_u.id = ${intoUserId} and from_u.id = ${fromUserId}
            and from_u.web_attribution_consent is not null`;
        // Experiment assignments move by the gap rule below: the account that already holds one
        // keeps it, the anonymous session's fills what is missing. An assignment is what makes a
        // variant sticky, and a run split across two ids would assign the same person twice.
        await tx`
          delete from onboarding_assignments a
          where a.user_id = ${fromUserId}
            and exists (
              select 1 from onboarding_assignments t
              where t.user_id = ${intoUserId} and t.experiment_id = a.experiment_id)`;
        await tx`update onboarding_assignments set user_id = ${intoUserId} where user_id = ${fromUserId}`;
        // Workouts follow their day, before the day rows themselves move: the surviving account's
        // existing day is the conflict signal. A same-id row on the survivor also wins, because the
        // primary key is (user, id) and Health's id is not proof two accounts mean one recording.
        await tx`
          delete from health_workouts w
          where w.user_id = ${fromUserId}
            and (exists (select 1 from health_days t where t.user_id = ${intoUserId} and t.date = w.date)
              or exists (select 1 from health_workouts t where t.user_id = ${intoUserId} and t.id = w.id))`;
        await tx`update health_workouts set user_id = ${intoUserId} where user_id = ${fromUserId}`;
        // Health days move, but NEVER over a day the real account already has. The direction is
        // anonymous -> real, and the real account's history is the one with deliberate corrections
        // in it. Filling a gap is a gift; overwriting is data loss with no undo. Matches
        // `store.memory.ts`; a test asserts both.
        await tx`
          delete from health_days h
          where h.user_id = ${fromUserId}
            and exists (
              select 1 from health_days t where t.user_id = ${intoUserId} and t.date = h.date
            )`;
        await tx`update health_days set user_id = ${intoUserId} where user_id = ${fromUserId}`;
        // A recording both accounts held survives only on the real one. Any authoritative day that
        // moved into a gap therefore has its count recomputed from the list it actually arrives with.
        await tx`
          update health_days h
          set workouts = (select count(*) from health_workouts w where w.user_id = ${intoUserId} and w.date = h.date)
          where h.user_id = ${intoUserId} and h.workouts_synced`;
        // Weigh-ins the anonymous session typed move by the same rule — a gap is a gift, a day
        // the real account already logged stays the real account's.
        await tx`
          delete from weights w
          where w.user_id = ${fromUserId}
            and exists (
              select 1 from weights t where t.user_id = ${intoUserId} and t.date = w.date
            )`;
        await tx`update weights set user_id = ${intoUserId} where user_id = ${fromUserId}`;
        // Badges: the real account's earned_at/seen_at stand; the rest move.
        await tx`delete from milestones m where m.user_id = ${fromUserId}
          and exists (select 1 from milestones t where t.user_id = ${intoUserId} and t.badge_id = m.badge_id)`;
        await tx`update milestones set user_id = ${intoUserId} where user_id = ${fromUserId}`;
        // DROPPED, not repointed — the merged-away account is anonymous, so these are the device
        // identity and, since #205, possibly a `telegram` row. Repointing either would let plain
        // device auth walk back into the full account after a sign-out, or hand whoever holds that
        // Telegram the account this one merged into. Matches `store.memory.ts`; a test says so, and
        // a dropped link is re-made in one tap (`linkTelegram` moves it).
        await tx`delete from identities where user_id = ${fromUserId}`;
        // THE DAY'S SLOT MOVES TOO. The anonymous session may already have been sent today's line;
        // a surviving account without it would be sent a second one. Never over a day the
        // surviving account already holds (its claim stands), and the send history follows so a
        // `sendId` in a delivered push still resolves.
        await tx`
          insert into push_slot (user_id, local_date, kind, ref, created_at)
            select ${intoUserId}, local_date, kind, ref, created_at from push_slot where user_id = ${fromUserId}
          on conflict (user_id, local_date) do nothing`;
        await tx`
          insert into push_claim (user_id, local_date, sender, kind, ref, created_at)
            select ${intoUserId}, local_date, sender, kind, ref, created_at from push_claim where user_id = ${fromUserId}
          on conflict (user_id, local_date, sender) do nothing`;
        await tx`
          insert into campaign_send (user_id, campaign_id, created_at)
            select ${intoUserId}, campaign_id, created_at from campaign_send where user_id = ${fromUserId}
          on conflict do nothing`;
        await tx`
          update users into_u set timezone = coalesce(into_u.timezone, from_u.timezone),
            timezone_by = case when into_u.timezone is null then from_u.timezone_by else into_u.timezone_by end,
            -- What was chosen on this phone a minute ago fills a gap: notifications off, offers, reminder times.
            push_off_at = coalesce(into_u.push_off_at, from_u.push_off_at),
            push_offers_at = coalesce(into_u.push_offers_at, from_u.push_offers_at),
            meal_reminders = coalesce(into_u.meal_reminders, from_u.meal_reminders)
          from users from_u where into_u.id = ${intoUserId} and from_u.id = ${fromUserId}`;

        // THE REFERRAL MOVES TOO (#899). The survivor's own referred_by stands and the anonymous
        // one's fills a gap — never as the survivor's own code, which would be an account referred
        // by itself. The later week wins. A grant follows the PERSON: the friend paid for through
        // the anonymous account is not paid for again through the real one. What the anonymous
        // account earned as a referrer — its friends, its grants, its shares — moves to the survivor.
        // Matches `store.memory.ts`; the contract suite says so.
        await tx`
          update users into_u set
            referred_by = coalesce(into_u.referred_by,
              case when from_u.referred_by <> into_u.id and not (into_u.entitlement_event_at is not null and not (into_u.entitlement_trial and into_u.entitlement_lifetime_product_id is null)) then from_u.referred_by end),
            referred_at = case when into_u.referred_by is null and from_u.referred_by <> into_u.id and not (into_u.entitlement_event_at is not null and not (into_u.entitlement_trial and into_u.entitlement_lifetime_product_id is null))
              then from_u.referred_at else into_u.referred_at end
          from users from_u
          where into_u.id = ${intoUserId} and from_u.id = ${fromUserId}`;
        await writeFreeDays(tx, intoUserId, free);
        await tx`
          update referral_grants set referred_id = ${intoUserId} where referred_id = ${fromUserId}
            and not exists (select 1 from referral_grants t where t.referred_id = ${intoUserId})`;
        await tx`
          update referral_grants set referrer_id = ${intoUserId}
          where referrer_id = ${fromUserId} and referred_id <> ${intoUserId}`;
        // Reward rows say where their days are held only after the grants have followed the
        // person: a date banked behind a live period, or a bank folded back into a date.
        if (movedDatedWeek) await bankDatedReferralGrants(tx, intoUserId);
        if (free.grants === "to-date") await unbankReferralGrants(tx, intoUserId);
        // The friends' rows in ONE id order before the repoint writes them — the order a
        // delivery locks its account set in and a shared referrer's delete takes them in
        // (#1390). Locked already, the repoint below never waits.
        await tx`select id from users where referred_by = ${fromUserId}::uuid and id <> ${intoUserId}::uuid order by id for update`;
        await tx`update users set referred_by = ${intoUserId} where referred_by = ${fromUserId} and id <> ${intoUserId}`;
        await tx`update referral_events set referrer_id = ${intoUserId} where referrer_id = ${fromUserId}`;
        await tx`update referral_refunds set referred_id = ${intoUserId} where referred_id = ${fromUserId}`;

        // Tokens are deleted, not moved: a token that pointed at the now-empty account must stop
        // working rather than silently start addressing someone else's diary.
        await tx`delete from tokens where user_id = ${fromUserId}`;
        // Re-pointed BEFORE the delete: `on delete cascade` would otherwise erase A→B when B goes.
        await tx`update merged_users set into_id = ${intoUserId} where into_id = ${fromUserId}`;
        // A redeemed free code follows the account that absorbed this one: the redemption is what keeps it once per account.
        await tx`
          update promo_redemptions set user_id = ${intoUserId}
          where user_id = ${fromUserId} and not exists (select 1 from promo_redemptions where user_id = ${intoUserId})`;
        await tx`delete from users where id = ${fromUserId}`;
        await tx`
          insert into merged_users (from_id, into_id) values (${fromUserId}, ${intoUserId})
          on conflict (from_id) do update set into_id = excluded.into_id`;
        return moved.length;
      });
    },

    async getProfile(userId) {
      const rows = await sql`select * from users where id = ${userId}`;
      return rows.length > 0 ? toProfile(rows[0]) : null;
    },

    async patchProfile(userId, patch: ProfilePatch) {
      return await applyProfilePatch(userId, patch);
    },

    async swapRestrictions(userId, from, to) {
      const rows = await sql`
        update users set restrictions = ${toPgTextArray(to)}
        where id = ${userId} and restrictions = ${toPgTextArray(from)}::text[] returning id`;
      return rows.length > 0;
    },

    async bonusUntil(userId) {
      const rows = await sql`select bonus_until from users where id = ${userId}`;
      const at = (rows[0] as { bonus_until: string | Date | null } | undefined)?.bonus_until ?? null;
      return at === null ? null : new Date(at).toISOString();
    },

    async bankedDays(userId) {
      const rows = await sql`select referral_banked_days from users where id = ${userId}`;
      return num((rows[0] as { referral_banked_days?: unknown } | undefined)?.referral_banked_days ?? 0);
    },

    async redeemReferral(userId, code, days) {
      // THE GATE, THEN THE GUARDED STATEMENT: the update holds users(me) and takes a foreign-key
      // key-share on the REFERRER's users row — two users rows, not one — so the pair's account
      // keys come first, the same {friend, referrer} gate a reward delivery takes. Without them
      // a redeem and a delivery can hold the two rows in opposite orders and deadlock (#1390).
      const at = new Date(now());
      const owner = await sql`select id from users where referral_code = ${code}`;
      if (owner.length === 0) return "unknown";
      const ownerId = String(owner[0].id);
      if (ownerId === userId) return "own";
      await lockAccounts(sql, [userId, ownerId]);
      // It matches only while this account's referred_by is still null and only a referrer that
      // is not this account — two redemptions racing still apply exactly one, and a code whose
      // owner vanished under the gate simply matches nothing. The credit follows in the same
      // transaction, so the guarded mark and its days commit or roll back together, and
      // `freeDays` is the only decider of where those days go.
      const applied = await sql`
        update users me set
          referred_by = ref.id,
          referred_at = ${at}::timestamptz
        from users ref
        where me.id = ${userId} and me.referred_by is null and not (me.entitlement_event_at is not null and not (me.entitlement_trial and me.entitlement_lifetime_product_id is null))
          -- "bought something": any purchase but a free trial that never converted (see RedeemOutcome)
          and ref.referral_code = ${code} and ref.id <> ${userId}
        returning me.id`;
      if (applied.length > 0) {
        await inTx((tx) => creditDays(tx, userId, days, at));
        return "ok";
      }
      // Nothing written; these reads only name the refusal. The owner is re-read because the
      // gate may have waited on its merge or delete: then the code is gone and it is "unknown",
      // not "paid" — which `referred_by is null` would answer for a vanished referrer.
      const ownerAfter = await sql`select id from users where referral_code = ${code}`;
      if (ownerAfter.length === 0) return "unknown";
      const me = await sql`select referred_by is not null as referred from users where id = ${userId}`;
      return me[0]?.referred === false ? "paid" : "already";
    },

    async promoCode(code) {
      const rows = await sql`
        select c.*, (select count(*)::int from promo_redemptions r where r.code = c.code) as redeemed
        from promo_codes c where c.code = ${code}`;
      const r = rows[0] as Record<string, unknown> | undefined;
      if (r === undefined) return null;
      return {
        code: String(r.code), kind: r.kind as "free" | "discount" | "trial",
        days: r.days === null ? null : num(r.days), discountCode: r.discount_code === null ? null : String(r.discount_code),
        percent: r.percent === null ? null : num(r.percent), checkoutUrl: r.checkout_url === null ? null : String(r.checkout_url),
        expiresAt: r.expires_at === null ? null : new Date(r.expires_at as string).toISOString(),
        maxRedemptions: r.max_redemptions === null ? null : num(r.max_redemptions), redeemed: num(r.redeemed),
      };
    },

    async putPromoCode(c) {
      await sql`
        insert into promo_codes (code, kind, days, discount_code, percent, checkout_url, expires_at, max_redemptions)
        values (${c.code}, ${c.kind}, ${c.days}, ${c.discountCode}, ${c.percent}, ${c.checkoutUrl}, ${c.expiresAt}::timestamptz, ${c.maxRedemptions})
        on conflict (code) do update set kind = excluded.kind, days = excluded.days, discount_code = excluded.discount_code,
          percent = excluded.percent, checkout_url = excluded.checkout_url, expires_at = excluded.expires_at, max_redemptions = excluded.max_redemptions`;
    },

    async createPromoCode(c) {
      const rows = await sql`
        insert into promo_codes (code, kind, days, discount_code, percent, checkout_url, expires_at, max_redemptions)
        values (${c.code}, ${c.kind}, ${c.days}, ${c.discountCode}, ${c.percent}, ${c.checkoutUrl}, ${c.expiresAt}::timestamptz, ${c.maxRedemptions})
        on conflict (code) do nothing returning code`;
      return rows.length > 0;
    },

    async promoCodes() {
      const rows = await sql`
        select c.*, (select count(*)::int from promo_redemptions r where r.code = c.code) as redeemed
        from promo_codes c order by c.code`;
      return rows.map((r: Record<string, unknown>) => ({
        code: String(r.code), kind: r.kind as "free" | "discount" | "trial",
        days: r.days === null ? null : num(r.days), discountCode: r.discount_code === null ? null : String(r.discount_code),
        percent: r.percent === null ? null : num(r.percent), checkoutUrl: r.checkout_url === null ? null : String(r.checkout_url),
        expiresAt: r.expires_at === null ? null : new Date(r.expires_at as string).toISOString(),
        maxRedemptions: r.max_redemptions === null ? null : num(r.max_redemptions), redeemed: num(r.redeemed),
      }));
    },

    async disablePromoCode(code, nowMs) {
      const at = new Date(nowMs);
      const changed = await sql`update promo_codes set expires_at = ${at}::timestamptz where code = ${code} returning code`;
      if (changed.length === 0) return null;
      const rows = await sql`
        select c.*, (select count(*)::int from promo_redemptions r where r.code = c.code) as redeemed
        from promo_codes c where c.code = ${code}`;
      const r = rows[0] as Record<string, unknown> | undefined;
      if (r === undefined) return null;
      return {
        code: String(r.code), kind: r.kind as "free" | "discount" | "trial",
        days: r.days === null ? null : num(r.days), discountCode: r.discount_code === null ? null : String(r.discount_code),
        percent: r.percent === null ? null : num(r.percent), checkoutUrl: r.checkout_url === null ? null : String(r.checkout_url),
        expiresAt: r.expires_at === null ? null : new Date(r.expires_at as string).toISOString(),
        maxRedemptions: r.max_redemptions === null ? null : num(r.max_redemptions), redeemed: num(r.redeemed),
      };
    },

    async issueSponsorCode({ sponsorId, login, days, code }) {
      const longer = await sql`select 1 from sponsor_codes where sponsor_id = ${sponsorId} and days > ${days}`;
      if (longer.length > 0) return null;
      await sql`delete from sponsor_codes where sponsor_id = ${sponsorId} and days < ${days} and redeemed_at is null`;
      await sql`insert into sponsor_codes (sponsor_id, days, login, code) values (${sponsorId}, ${days}, ${login}, ${code})
        on conflict (sponsor_id, days) do nothing`;
      const rows = await sql`select * from sponsor_codes where sponsor_id = ${sponsorId} and days = ${days}`;
      return sponsorCodeOf(rows[0]);
    },
    async sponsorCodeSent(code, sentTo) {
      await sql`update sponsor_codes set sent_to = ${sentTo} where code = ${code}`;
    },
    async sponsorCodes() {
      const rows = await sql`select * from sponsor_codes order by issued_at, code`;
      return (rows as unknown[]).map(sponsorCodeOf);
    },
    async redeemSponsorCode(userId, code, nowMs) {
      const at = new Date(nowMs);
      // The account's gate FIRST, the same `account:`+id key mergeUsers takes (#1342, #1412): a
      // redeem and a merge or delete on one account serialise on it. Without it the spend could
      // commit and creditDays then meet a deleted row — a code spent with no days given. The
      // probe under the gate is the answer the engine follows to the survivor, and it makes
      // creditDays' silent "no such row" unreachable here.
      await lockAccounts(sql, [userId]);
      if ((await sql`select 1 from users where id = ${userId}`).length === 0) return "gone";
      // The update is the lock: of two racing redemptions, one finds the row already redeemed.
      const got = await sql`update sponsor_codes set redeemed_at = ${at}::timestamptz
        where code = ${code} and redeemed_at is null returning days`;
      if (got.length === 0) {
        return (await sql`select 1 from sponsor_codes where code = ${code}`).length > 0 ? "already" : "unknown";
      }
      await inTx((tx) => creditDays(tx, userId, num((got[0] as { days: unknown }).days), at));
      return "ok";
    },

    async redeemPromoCampaign(userId, code, nowMs) {
      const at = new Date(nowMs);
      // The account's gate FIRST, the same `account:`+id key mergeUsers takes (#1342): a redeem
      // and a merge on one account serialise on it, so the insert's key-share can never queue
      // behind a merge's row lock and wake to a deleted users row (23503). The probe under the
      // gate is the answer the engine follows to the survivor.
      await lockAccounts(sql, [userId]);
      if ((await sql`select 1 from users where id = ${userId}`).length === 0) return "gone";
      // The code row is locked for the rest of the statement's transaction so the cap is counted
      // against a stable table: two redemptions of the last slot serialise, and one applies.
      const rows = await sql`select kind, days, expires_at, max_redemptions from promo_codes where code = ${code} for update`;
      const c = rows[0] as { kind: string; days: unknown; expires_at: unknown; max_redemptions: unknown } | undefined;
      if (c === undefined || (c.kind !== "free" && c.kind !== "trial")) return "already";
      if (c.expires_at !== null && new Date(c.expires_at as string).getTime() <= nowMs) return "expired";
      const done = await sql`select 1 from promo_redemptions where user_id = ${userId}`;
      if (done.length > 0) return "already";
      if (c.max_redemptions !== null) {
        const n = await sql`select count(*)::int as n from promo_redemptions where code = ${code}`;
        if (num((n[0] as { n: unknown }).n) >= num(c.max_redemptions)) return "exhausted";
      }
      const ins = await sql`
        insert into promo_redemptions (user_id, code, redeemed_at) values (${userId}, ${code}, ${at}::timestamptz)
        on conflict do nothing returning user_id`;
      if (ins.length === 0) return "already";
      if (c.kind === "free") await inTx((tx) => creditDays(tx, userId, num(c.days), at));
      return "ok";
    },

    async hasPromoRedemption(userId, code) {
      const rows = await sql`select 1 from promo_redemptions where user_id = ${userId} and code = ${code}`;
      return rows.length > 0;
    },

    async grantReferralWeek(referredId, eventAt, days, transactionId, originalTransactionId) {
      // RevenueCat can name an id that is not one of ours; a uuid column would throw on it.
      if (!UUID.test(referredId)) return false;
      return await deliverReferralReward(referredId, {
        kind: "payment", eventAt, days, transactionId, originalTransactionId,
      });
    },

    async revokeReferralWeek(referredId, transactionId) {
      if (!UUID.test(referredId) || transactionId === "") return false;
      return await deliverReferralReward(referredId, { kind: "refund", transactionId });
    },

    async recordReferralShare(userId, via) {
      await sql`insert into referral_events (kind, referrer_id, via, at)
                select 'share', id, ${via}, ${new Date(now())} from users where id = ${userId}`;
    },

    async recordReferralOpen(code) {
      const rows = await sql`
        insert into referral_events (kind, referrer_id, via, at)
        select 'open', id, '', ${new Date(now())} from users where referral_code = ${code}
        returning id`;
      return rows.length > 0;
    },

    async recordReferralRefusal(reason) {
      await sql`insert into referral_refusals (reason, at) values (${reason}, ${new Date(now())})`;
    },

    async referralStats(range, timezone) {
      const { from: lo, to: hi } = range;
      const perDay = await sql`
        select d.day, sum(d.shared)::int as shared, sum(d.opened)::int as opened,
               sum(d.joined)::int as joined, sum(d.paid)::int as paid
        from (
          select (at at time zone ${timezone})::date::text as day, (kind = 'share')::int as shared, (kind = 'open')::int as opened, 0 as joined, 0 as paid
            from referral_events where (${lo === null} or at >= ${lo}) and (${hi === null} or at <= ${hi})
          union all
          select (referred_at at time zone ${timezone})::date::text, 0, 0, 1, 0 from users
           where referred_at is not null and (${lo === null} or referred_at >= ${lo}) and (${hi === null} or referred_at <= ${hi})
          union all
          select (event_at at time zone ${timezone})::date::text, 0, 0, 0, 1 from referral_grants
           where (${lo === null} or event_at >= ${lo}) and (${hi === null} or event_at <= ${hi}) and revoked_at is null
        ) d group by d.day order by d.day desc`;
      const via = await sql`
        select via, count(*)::int as shares from referral_events
        where kind = 'share' and (${lo === null} or at >= ${lo}) and (${hi === null} or at <= ${hi}) group by via order by 2 desc, 1`;
      const refusals = await sql`
        select reason, count(*)::int as n from referral_refusals
        where (${lo === null} or at >= ${lo}) and (${hi === null} or at <= ${hi}) group by reason`;
      const totals = await sql`
        with sharers as (select distinct referrer_id from referral_events where kind = 'share' and (${lo === null} or at >= ${lo}) and (${hi === null} or at <= ${hi}))
        select (select count(*) from sharers)::int as sharers,
               (select count(*) from sharers s where exists (
                  select 1 from users f where f.referred_by = s.referrer_id
                    and f.referred_at is not null
                    and (${lo === null} or f.referred_at >= ${lo}) and (${hi === null} or f.referred_at <= ${hi})))::int as sharers_joined,
               (select count(*) from referral_grants where (${lo === null} or event_at >= ${lo}) and (${hi === null} or event_at <= ${hi}) and revoked_at is null and days < 14)::int as monthly,
               (select count(*) from referral_grants where (${lo === null} or event_at >= ${lo}) and (${hi === null} or event_at <= ${hi}) and revoked_at is null and days >= 14)::int as yearly,
               (select coalesce(sum(days), 0) from referral_grants where (${lo === null} or event_at >= ${lo}) and (${hi === null} or event_at <= ${hi}) and revoked_at is null)::int as granted`;
      const t = totals[0] as Record<string, number>;
      const by = Object.fromEntries((refusals as { reason: string; n: number }[]).map((r) => [r.reason, r.n]));
      return {
        days: (perDay as Record<string, unknown>[]).map((r) => ({
          day: String(r.day), shared: num(r.shared), opened: num(r.opened), joined: num(r.joined), paid: num(r.paid),
        })),
        via: (via as { via: string; shares: number }[]).map((r) => ({ via: r.via, shares: num(r.shares) })),
        refusals: { unknown: by.unknown ?? 0, own: by.own ?? 0, already: by.already ?? 0, paid: by.paid ?? 0 },
        sharers: num(t.sharers), sharersJoined: num(t.sharers_joined),
        paidMonthly: num(t.monthly), paidYearly: num(t.yearly), daysGranted: num(t.granted),
      };
    },

    async referralOf(userId) {
      const rows = await sql`
        select u.referral_code, u.referred_by is not null as applied,
               (select r.referral_code from users r where r.id = u.referred_by) as referred_by_code,
               (select count(*) from users f where f.referred_by = u.id) as joined,
               (select count(*) from referral_grants g where g.referrer_id = u.id and g.revoked_at is null) as subscribed,
               (select coalesce(sum(g.days), 0) from referral_grants g where g.referrer_id = u.id and g.revoked_at is null) as days,
               (select count(*) from referral_events e where e.referrer_id = u.id and e.kind = 'share') as shares
          from users u where u.id = ${userId}`;
      const r = rows[0] as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        code: String(r.referral_code), applied: r.applied === true,
        referredBy: (r.referred_by_code as string | null) ?? null, joined: num(r.joined),
        subscribed: num(r.subscribed), daysEarned: num(r.days), shares: num(r.shares),
      };
    },

    async referrerOf(userId) {
      const rows = await sql`select referred_by from users where id = ${userId}`;
      return rows.length === 0 ? null : ((rows[0].referred_by as string | null) ?? null);
    },

    async getEntitlement(userId) {
      const rows = await sql`
        select entitlement_expires_at, entitlement_product_id, entitlement_event_at,
               entitlement_lifetime_product_id, entitlement_trial, entitlement_sandbox, entitlement_store
        from users where id = ${userId}`;
      const r = rows[0];
      // `entitlement_event_at` is what proves a record exists, NOT either grant: an account can
      // hold a lifetime with no subscription expiry, and treating that as "no record" would revoke
      // it on every read.
      if (!r || !r.entitlement_event_at) return null;
      return {
        expiresAt: r.entitlement_expires_at
          ? new Date(r.entitlement_expires_at as string).toISOString()
          : null,
        lifetimeProductId: (r.entitlement_lifetime_product_id as string | null) ?? null,
        productId: (r.entitlement_product_id as string | null) ?? "",
        eventAt: new Date(r.entitlement_event_at as string).toISOString(),
        trial: r.entitlement_trial === true,
        ...(r.entitlement_store ? { store: String(r.entitlement_store) } : {}),
        ...(r.entitlement_sandbox === true ? { sandbox: true } : {}),
      };
    },

    async mergedInto(userId) {
      const rows = await sql`select into_id from merged_users where from_id = ${userId}`;
      return rows.length > 0 ? String(rows[0].into_id) : null;
    },

    async moveEntitlement(fromUserIdArg, intoUserIdArg, eventAtIso) {
      // Ids arrive as text but the rows compare as uuids: an upper-cased id is the same account.
      // Lowered BEFORE the self-transfer guard, so 'from' equal to 'into' in another case is still
      // the same account — and so `held` below is never read through the caller's casing (#1399).
      const fromUserId = fromUserIdArg.toLowerCase(), intoUserId = intoUserIdArg.toLowerCase();
      if (fromUserId === intoUserId) return false;
      // Both rows locked, the shared rule applied, both written back, all in one transaction: the
      // decision reads only rows this transaction holds, so a concurrent delivery waits for it.
      return await inTx(async (tx) => {
        await lockAccounts(tx, [fromUserId, intoUserId]);
        await lockReferralGrantsFor(tx, [fromUserId, intoUserId]);
        const held = await lockEntitlements(tx, [fromUserId, intoUserId]);
        const from = held[fromUserId];
        const into = held[intoUserId];
        if (!from || into === undefined) return false;
        const fromFree = await lockFreeDays(tx, fromUserId);
        const intoFree = await lockFreeDays(tx, intoUserId);
        if (fromFree === null || intoFree === null) return false;
        const d = decideTransfer(from, into, fromFree, intoFree, eventAtIso, now());
        if (d === null) return false;
        if (d.into.freeDays !== null) {
          await writeFreeDays(tx, intoUserId, d.into.freeDays);
          if (d.into.freeDays.grants === "to-bank") await bankDatedReferralGrants(tx, intoUserId);
          if (d.into.freeDays.grants === "to-date") await unbankReferralGrants(tx, intoUserId);
        }
        // The source decides from the record BEFORE the transfer clears its expiry. Its bank then
        // becomes the date that keeps the unused free time on the account the period left.
        if (d.from.freeDays !== null) {
          await writeFreeDays(tx, fromUserId, d.from.freeDays);
          if (d.from.freeDays.grants === "to-date") await unbankReferralGrants(tx, fromUserId);
        }
        await writeEntitlement(tx, intoUserId, d.into.record);
        await writeEntitlement(tx, fromUserId, d.from.record);
        return true;
      });
    },

    async recordRevenueCatEvent(e) {
      const a = e.acquisition;
      // The owner is resolved IN the insert: an id naming no account of ours (or one deleted since)
      // is kept with no owner rather than failing the foreign key, which would be a 500 and a
      // RevenueCat retry, forever, for a delivery that was always going to be logged.
      const rows = await sql`
        insert into revenuecat_events (
          id, user_id, type, product_id, period_type, presented_offering_id, price, currency,
          price_in_purchased_currency, store, country_code, environment, event_at, offer_code,
          acq_source, acq_campaign, acq_adgroup, acq_keyword)
        values (
          ${e.id}, (select id from users where id = ${e.userId}::uuid), ${e.type}, ${e.productId}, ${e.periodType},
          ${e.presentedOfferingId}, ${e.price}, ${e.currency}, ${e.priceInPurchasedCurrency}, ${e.store},
          ${e.countryCode}, ${e.environment}, ${new Date(e.eventAt)}, ${e.offerCode},
          ${a?.source ?? null}, ${a?.campaign ?? null}, ${a?.adGroup ?? null}, ${a?.keyword ?? null})
        on conflict (id) do nothing
        returning id`;
      return rows.length > 0;
    },

    async revenueCatEventsOf(userId) {
      const rows = await sql`
        select * from revenuecat_events where user_id = ${userId} order by event_at, received_at`;
      return rows.map((r: Record<string, unknown>): RevenueCatEventRow => {
        const s = (v: unknown) => (v == null ? null : String(v));
        const n = (v: unknown) => (v == null ? null : Number(v));
        return {
          id: String(r.id), userId: s(r.user_id), type: String(r.type), productId: s(r.product_id),
          periodType: s(r.period_type), presentedOfferingId: s(r.presented_offering_id), price: n(r.price),
          currency: s(r.currency), priceInPurchasedCurrency: n(r.price_in_purchased_currency), store: s(r.store),
          countryCode: s(r.country_code), environment: s(r.environment),
          eventAt: new Date(r.event_at as string).toISOString(), offerCode: s(r.offer_code),
          acquisition: r.acq_source == null ? null : {
            source: String(r.acq_source), campaign: s(r.acq_campaign), adGroup: s(r.acq_adgroup), keyword: s(r.acq_keyword),
          },
        };
      });
    },

    async promoStats(since, environment) {
      // `cohort` is the window and decides first/last seen; `first_coded` is deliberately over the
      // whole log, because a renewal in the window can carry the code of a redemption before it.
      // The paid answer is conversion after THAT first coded event, not after the window opened.
      // All three read ONE RevenueCat environment: sandbox proof events never enter production's
      // numbers, and the optional sandbox read is its own cohort rather than a mixture.
      const rows = await sql`
        with cohort as (
          select e.offer_code, e.user_id, min(e.event_at) as first_seen, max(e.event_at) as last_seen
            from revenuecat_events e
            join users u on u.id = e.user_id
           where e.offer_code is not null and e.user_id is not null
             and e.environment = ${environment} and e.event_at >= ${since}
           group by e.offer_code, e.user_id
        ), first_coded as (
          select offer_code, user_id, min(event_at) as first_at
            from revenuecat_events
           where offer_code is not null and user_id is not null and environment = ${environment}
           group by offer_code, user_id
        ), converted as (
          select distinct c.offer_code, c.user_id
            from cohort c
            join first_coded f on f.offer_code = c.offer_code and f.user_id = c.user_id
           where exists (
             select 1 from revenuecat_events p
              where p.user_id = c.user_id and p.environment = ${environment}
                and p.type in ('RENEWAL', 'INITIAL_PURCHASE')
                and p.price > 0 and p.event_at >= f.first_at
           )
        )
        select c.offer_code, c.user_id, c.first_seen, c.last_seen, (p.user_id is not null) as paid
          from cohort c
          left join converted p on p.offer_code = c.offer_code and p.user_id = c.user_id
         order by c.offer_code, c.user_id`;
      return rows.map((r: Record<string, unknown>) => ({
        offerCode: String(r.offer_code), userId: String(r.user_id), paid: r.paid === true,
        firstSeenAt: new Date(r.first_seen as string).toISOString(),
        lastSeenAt: new Date(r.last_seen as string).toISOString(),
      }));
    },

    async acquisitionOf(userId) {
      const [r] = await sql`
        select acq_source, acq_campaign, acq_adgroup, acq_keyword, acq_via from users
        where id = ${userId} and acq_via is not null`;
      if (!r) return null;
      const s = (v: unknown) => (v == null ? null : String(v));
      return {
        source: String(r.acq_source), campaign: s(r.acq_campaign), adGroup: s(r.acq_adgroup),
        keyword: s(r.acq_keyword), via: r.acq_via as Acquisition["via"],
      };
    },

    async putAcquisition(userId, a) {
      // The guard is the write's own: Apple's answer, once stored, is never replaced.
      const rows = await sql`
        update users set acq_source = ${a.source}, acq_campaign = ${a.campaign}, acq_adgroup = ${a.adGroup},
          acq_keyword = ${a.keyword}, acq_via = ${a.via}
        where id = ${userId} and acq_via is distinct from 'adservices'
        returning id`;
      return rows.length > 0;
    },

    async putPendingAttribution(userId, token, nextAttemptAt, expiresAt) {
      // `insert … select` keeps the no-such-account answer empty rather than a foreign-key error,
      // matching the memory store. The deterministic id makes the client's retry idempotent.
      await sql`
        insert into adservices_tokens (id, user_id, token, status, next_attempt_at, expires_at)
        select ${pendingAttributionId(token)}::uuid, ${userId}::uuid, ${token}, 'pending',
          ${new Date(nextAttemptAt)}, ${new Date(expiresAt)}
        where exists (select 1 from users where id = ${userId}::uuid)
        on conflict (id) do nothing`;
    },

    async pendingAttributionsOf(userId) {
      const rows = await sql`
        select id, user_id, status, token, attempts, next_attempt_at, expires_at, claim_id
        from adservices_tokens where user_id = ${userId} order by created_at, id`;
      return rows.map(toPendingAttribution);
    },

    async claimPendingAttributions(nowMs, claimUntil, limit) {
      const rows = await sql`
        with picked as (
          select id from adservices_tokens
          where status = 'pending' and next_attempt_at <= ${new Date(nowMs)}
          order by next_attempt_at
          limit ${limit}
          for update skip locked
        )
        update adservices_tokens t
        set claim_id = gen_random_uuid(), next_attempt_at = ${new Date(claimUntil)}, updated_at = now()
        from picked
        where t.id = picked.id and t.status = 'pending'
        returning t.id, t.user_id, t.status, t.token, t.attempts, t.next_attempt_at, t.expires_at, t.claim_id`;
      return rows.map(toPendingAttribution);
    },

    async reschedulePendingAttribution(userId, id, claimId, nextAttemptAt) {
      if (!PENDING_ATTRIBUTION_TRANSITIONS.pending.includes("pending")) return false;
      const rows = await sql`
        update adservices_tokens
        set attempts = attempts + 1, next_attempt_at = ${new Date(nextAttemptAt)}, claim_id = null, updated_at = now()
        where id = ${id}::uuid and user_id = ${userId}::uuid and status = 'pending' and claim_id = ${claimId}::uuid
        returning id`;
      return rows.length > 0;
    },

    async settlePendingAttribution(userId, id, claimId, outcome) {
      if (!PENDING_ATTRIBUTION_TRANSITIONS.pending.includes(outcome)) return false;
      const rows = await sql`
        update adservices_tokens
        set status = ${outcome}, token = null, claim_id = null, updated_at = now()
        where id = ${id}::uuid and user_id = ${userId}::uuid and status = 'pending' and claim_id = ${claimId}::uuid
        returning id`;
      return rows.length > 0;
    },

    async settlePendingAttributionByToken(userId, token, outcome) {
      if (!PENDING_ATTRIBUTION_TRANSITIONS.pending.includes(outcome)) return false;
      const rows = await sql`
        update adservices_tokens
        set status = ${outcome}, token = null, claim_id = null, updated_at = now()
        where id = ${pendingAttributionId(token)}::uuid and user_id = ${userId}::uuid and status = 'pending' and claim_id is null
        returning id`;
      return rows.length > 0;
    },

    async webAttributionConsentOf(userId) {
      const [r] = await sql`select web_attribution_consent from users where id = ${userId}`;
      return r?.web_attribution_consent ?? null;
    },

    async setWebAttributionConsent(userId, consented) {
      await sql`update users set web_attribution_consent = ${consented} where id = ${userId}`;
    },

    async adoptWebAttributionConsent(userId, accepted) {
      // One statement, so a Decline committed between a read and a write cannot be undone by it.
      const [r] = await sql`
        update users set web_attribution_consent =
          case when ${accepted} then coalesce(web_attribution_consent, true) else false end
        where id = ${userId}
        returning web_attribution_consent`;
      return r?.web_attribution_consent ?? null;
    },

    async putEntitlement(userId, patch) {
      // EACH GRANT IS GUARDED BY ITS OWN CLOCK. A patch speaks for exactly one of them, and
      // `decidePurchase` orders it against the stream it belongs to — a renewal arriving late is
      // stale only with respect to other subscription events; it says nothing about the unlock
      // and must not be refused by it. The row is locked before the decision reads it, so the
      // condition the write's `where` used to carry now lives in the one pure function, and a
      // second delivery waits on the lock and re-decides on the newest row (READ COMMITTED).
      //
      // `entitlement_event_at` is bumped by both and read by neither: it is the record's existence
      // marker, which is what tells "bought something once" apart from "never bought".
      const noFree: FreeDaysState = { subscriptionExpiresAt: null, bonusUntil: null, bankedDays: 0 };
      if (patch.expiresAt !== undefined) {
        return await inTx(async (tx) => {
          await lockAccounts(tx, [userId]);
          await lockReferralGrants(tx, userId);
          const held = await lockPurchaseState(tx, userId);
          if (held === null) return false;
          const d = decidePurchase(held.record, held.free, patch, now());
          if (!d.applied) return false;
          // Only the SUBSCRIPTION columns: the lifetime pair is never written back here, so a
          // record the decision could not see could not be erased by one either.
          const at = (v: string | null) => (v === null ? null : new Date(v));
          await tx`
            update users set
              referral_banked_days = ${d.freeDays!.bankedDays}::int,
              bonus_until = ${at(d.freeDays!.bonusUntil)},
              entitlement_expires_at       = ${at(d.record.expiresAt)},
              entitlement_expires_event_at = ${at(d.record.expiresEventAt)},
              entitlement_product_id       = ${d.record.productId},
              entitlement_trial            = ${d.record.trial === true},
              entitlement_store            = ${d.record.store ?? null},
              entitlement_sandbox          = ${d.record.sandbox === true},
              entitlement_event_at         = ${new Date(d.record.eventAt)}
            where id = ${userId}`;
          if (d.freeDays!.grants === "to-bank") await bankDatedReferralGrants(tx, userId);
          // An already-over later end folds the bank into a date (#1347): its grants follow it.
          if (d.freeDays!.grants === "to-date") await unbankReferralGrants(tx, userId);
          return true;
        });
      }
      if (patch.lifetimeProductId === undefined) return false;

      // The ONE row is the only lock this path takes: NO KEY UPDATE, the strength today's UPDATE
      // takes — FOR UPDATE would also wait on a foreign-key KEY SHARE holder, and one of those
      // upgrading its lock is a possible new cycle. Clearing is conditional on the stored unlock
      // having come from this same product; `decidePurchase` checks it on the locked read, and the
      // write touches only the lifetime columns, never the subscription's.
      return await inTx(async (tx) => {
        const rows = await tx`
          select entitlement_expires_at, entitlement_expires_event_at, entitlement_trial, entitlement_sandbox,
                 entitlement_product_id, entitlement_lifetime_product_id, entitlement_lifetime_event_at,
                 entitlement_event_at, entitlement_store
          from users where id = ${userId} for no key update`;
        const r = rows[0] as Record<string, unknown> | undefined;
        if (r === undefined) return false;
        const d = decidePurchase(clockedEntitlement(r), noFree, patch, now());
        if (!d.applied) return false;
        await tx`
          update users set
            entitlement_lifetime_product_id = ${patch.lifetimeProductId},
            entitlement_lifetime_event_at   = ${new Date(patch.eventAt)},
            entitlement_sandbox             = ${patch.sandbox === true},
            entitlement_event_at            = ${new Date(d.record.eventAt)}
          where id = ${userId}`;
        return true;
      });
    },

    async getOnboardingContent() {
      const rows = await sql`select content from onboarding_content where id = 1`;
      if (rows.length === 0) return null;
      return json<OnboardingContentSet | null>(rows[0].content, null);
    },

    async getNotificationCopy() {
      const rows = await sql`select copy from notification_copy where id = 1`;
      if (rows.length === 0) return null;
      return json<NotificationCopySet | null>(rows[0].copy, null);
    },

    async getOnboardingExamples() {
      const rows = await sql`select examples, version from onboarding_examples where id = 1`;
      if (rows.length === 0) return null;
      // An unreadable document is still a row with a version: the engine's read refuses it and the
      // next save, at this version, replaces it.
      return { table: json<ExampleTable>(rows[0].examples, {} as ExampleTable), version: Number(rows[0].version) };
    },

    async putOnboardingExamples(table, expected) {
      // The parameter is the OBJECT — see `putNotificationCopy` for why `JSON.stringify` would store a jsonb string.
      // The version guard is in the statement: a save that read an older version matches no row.
      const rows = await sql`
        insert into onboarding_examples (id, examples, version, updated_at) values (1, ${table}::jsonb, 1, now())
        on conflict (id) do update set examples = excluded.examples, version = onboarding_examples.version + 1, updated_at = now()
          where onboarding_examples.version = ${expected}
        returning version`;
      return rows.length === 0 ? null : Number(rows[0].version);
    },

    async getPrompts() {
      // The newest revision of each key, in one statement. `distinct on` is Postgres's own way of
      // saying "one row per key", and the order is what picks which one — the memory store does
      // the same with a max.
      const rows = await sql`
        select distinct on (key) key, version, text, source, updated_at
        from llm_prompts
        order by key, version desc`;
      return rows.map(toPromptRevision);
    },

    async promptRevisions(key) {
      const rows = await sql`
        select key, version, text, source, updated_at
        from llm_prompts where key = ${key} order by version desc`;
      return rows.map(toPromptRevision);
    },

    async putPrompt(key, text, source) {
      // THE VERSION IS COMPUTED IN THE STATEMENT, not read first and incremented here: two admins
      // saving at once would both read the same number, and the second insert would fail on the
      // primary key rather than silently overwrite — but the rule this workspace states is that a
      // state condition lives in the store's own guarded statement, and this is one.
      const rows = await sql`
        insert into llm_prompts (key, version, text, source, updated_at)
        values (
          ${key},
          (select coalesce(max(version), 0) + 1 from llm_prompts where key = ${key}),
          ${text},
          ${source},
          now()
        )
        returning version`;
      return Number(rows[0]!.version);
    },

    async switchEnabled(key) {
      const rows = await sql`select enabled from admin_switches where key = ${key} order by id desc limit 1`;
      return rows.length === 0 ? null : Boolean(rows[0]!.enabled);
    },

    async setSwitch(key, enabled, adminId) {
      await sql`insert into admin_switches (key, enabled, set_by) values (${key}, ${enabled}, ${adminId})`;
    },

    async adminValue(key) {
      const rows = await sql`select value from admin_values where key = ${key} order by id desc limit 1`;
      return rows.length > 0 ? num(rows[0].value) : null;
    },

    async setAdminValue(key, value, adminId) {
      await sql`insert into admin_values (key, value, set_by) values (${key}, ${value}, ${adminId})`;
    },

    async adminValueHistory(limit) {
      const rows = await sql`
        select key, value, set_by, set_at from admin_values order by id desc limit ${limit}`;
      return rows.map((r: Record<string, unknown>) => ({
        key: r.key as AdminValueKey, value: num(r.value),
        set_by: String(r.set_by), set_at: new Date(r.set_at as string).toISOString(),
      }));
    },

    async switchHistory(limit) {
      const rows = await sql`
        select key, enabled, set_by, set_at from admin_switches order by id desc limit ${limit}`;
      return rows.map((r: Record<string, unknown>) => ({
        key: String(r.key) as SwitchKey,
        enabled: Boolean(r.enabled),
        set_by: String(r.set_by),
        set_at: new Date(r.set_at as string).toISOString(),
      }));
    },

    async putNotificationCopy(lang, copy) {
      // `jsonb_set` ON THE LOCKED ROW, never on a document the caller composed from a read it took
      // first. Inside `do update` the existing row is readable as `notification_copy.copy`, so the
      // merge happens where the write happens — and a save in another language that landed between
      // this caller's read and its write survives instead of being carried away by it.
      //
      // THE PARAMETER IS THE OBJECT, not `JSON.stringify` of it. Bun's driver already encodes a
      // bound value as jsonb, so a STRING parameter lands as a jsonb string and `::jsonb` on it is
      // a no-op — which is what this column has held all along. Nothing noticed, because `json()`
      // on the read parses a string as happily as it passes an object through. It matters now:
      // `jsonb_set` on a scalar is an error, so the merge cannot happen on a document that is
      // secretly text. `legacyJsonb` upgrades such a row in place on the first write after this.
      await sql`
        insert into notification_copy (id, copy, updated_at)
        values (1, jsonb_build_object(${lang}::text, ${copy}::jsonb), now())
        on conflict (id) do update
          set copy = jsonb_set(
                case when jsonb_typeof(notification_copy.copy) = 'string'
                     then (notification_copy.copy #>> '{}')::jsonb
                     when jsonb_typeof(notification_copy.copy) <> 'object' then '{}'::jsonb
                     -- A bare pre-#358 revision, keyed by message id rather than language.
                     when notification_copy.copy ?| array['evening','trial-day5','trial-day6','trial-end','trial-started']
                     then jsonb_build_object('en', notification_copy.copy)
                     else coalesce(notification_copy.copy, '{}'::jsonb) end,
                array[${lang}], ${copy}::jsonb, true),
              updated_at = now()`;
    },

    async listPushTemplates() {
      const rows = await sql`
        select key, lang, variant, title, body, status, reviewed_by, reviewed_at, updated_at
        from push_templates order by key, lang, variant`;
      const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
      return rows.map((r: Record<string, unknown>) => ({
        key: r.key, lang: r.lang, variant: r.variant, title: r.title, body: r.body, status: r.status,
        reviewed_by: (r.reviewed_by as string | null) ?? null,
        reviewed_at: iso(r.reviewed_at), updated_at: iso(r.updated_at)!,
      })) as PushTemplateRow[];
    },

    async seedPushTemplates(rows) {
      // `do nothing` on the key: the shipped copy can arrive twice, from two replicas, and can
      // never overwrite what an admin has since saved.
      for (const r of rows) {
        await sql`
          insert into push_templates (key, lang, variant, title, body, status, reviewed_by, reviewed_at, updated_at)
          values (${r.key}, ${r.lang}, ${r.variant}, ${r.title}, ${r.body}, ${r.status},
                  ${r.reviewed_by}, ${r.reviewed_at}, ${r.updated_at})
          on conflict (key, lang, variant) do nothing`;
      }
    },

    async putPushTemplate(r) {
      await sql`
        insert into push_templates (key, lang, variant, title, body, status, reviewed_by, reviewed_at, updated_at)
        values (${r.key}, ${r.lang}, ${r.variant}, ${r.title}, ${r.body}, ${r.status},
                ${r.reviewed_by}, ${r.reviewed_at}, ${r.updated_at})
        on conflict (key, lang, variant) do update
          set title = excluded.title, body = excluded.body, status = excluded.status,
              reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at,
              updated_at = excluded.updated_at`;
    },

    async putOnboardingContent(lang, content, floorVersion) {
      // ONE STATEMENT, because the merge AND the version both have to read the row they are
      // writing, under its lock. Computed from a read the engine did first, two admins saving two
      // languages at once lose one of the languages and land on one version number between them —
      // two revisions, different words, one funnel row.
      //
      // THE `version` COLUMN IS NOW LOAD-BEARING. It used to be an operator's convenience, written
      // and never read back; it is what makes this one statement instead of a scan of the JSON,
      // because it already holds the highest number any language has been given. Keep writing it.
      //
      // The parameter is the OBJECT — see `putNotificationCopy` for why `JSON.stringify` would
      // silently store text, and for what the `jsonb_typeof` guard is repairing.
      const rows = await sql`
        insert into onboarding_content (id, version, content, updated_at)
        values (1, ${floorVersion}, jsonb_build_object(
          ${lang}::text, ${content}::jsonb || jsonb_build_object('version', ${floorVersion})), now())
        on conflict (id) do update
          set content = jsonb_set(
                case when jsonb_typeof(onboarding_content.content) = 'string'
                     then (onboarding_content.content #>> '{}')::jsonb
                     when jsonb_typeof(onboarding_content.content) <> 'object' then '{}'::jsonb
                     -- A BARE pre-#358 revision: one OnboardingContent, no language
                     -- dimension. It is an object, so the guards above pass it through and
                     -- jsonb_set hangs the language off it beside screens; storedContentSet
                     -- reads that hybrid as bare English, so every non-English save
                     -- succeeded, returned a version and was invisible. It was English
                     -- because English was all there was, so it becomes en.
                     -- (No backticks in here: this is inside a template literal.)
                     when onboarding_content.content ? 'screens'
                     then jsonb_build_object('en', onboarding_content.content)
                     else coalesce(onboarding_content.content, '{}'::jsonb) end,
                array[${lang}],
                ${content}::jsonb || jsonb_build_object(
                  'version', greatest(${floorVersion}, coalesce(onboarding_content.version, 0) + 1)),
                true),
              version = greatest(${floorVersion}, coalesce(onboarding_content.version, 0) + 1),
              updated_at = now()
        returning version`;
      return Number(rows[0]!.version);
    },

    // ── Onboarding experiments (ieat-app#2669) ──────────────────────────────────────────────

    async listScreenTemplates() {
      const rows = await sql`
        select distinct on (key) key, version, renderer, blocks, strings, note, created_by, created_at
        from screen_templates order by key, version desc`;
      return rows.map(toScreenTemplate);
    },

    async screenTemplate(key, version) {
      const rows = await sql`
        select key, version, renderer, blocks, strings, note, created_by, created_at
        from screen_templates where key = ${key} and version = ${version}`;
      return rows.length === 0 ? null : toScreenTemplate(rows[0]!);
    },

    async putScreenTemplate(key, draft, createdBy) {
      // The next version is computed IN the insert; a concurrent put that computed the same one
      // hits the primary key and this answers null rather than overwriting it.
      const rows = await sql`
        insert into screen_templates (key, version, renderer, blocks, strings, note, created_by)
        select ${key}, coalesce(max(version), 0) + 1, ${draft.renderer}, ${draft.blocks}::jsonb,
               ${draft.strings}::jsonb, ${draft.note ?? null}, ${createdBy}
        from screen_templates where key = ${key}
        on conflict (key, version) do nothing
        returning key, version, renderer, blocks, strings, note, created_by, created_at`;
      return rows.length === 0 ? null : toScreenTemplate(rows[0]!);
    },

    async putTemplateAsset(sha256, mime, bytes) {
      await sql`insert into template_assets (sha256, mime, bytes) values (${sha256}, ${mime}, ${bytes})
        on conflict (sha256) do nothing`;
    },

    async templateAsset(sha256) {
      const rows = await sql`select mime, bytes from template_assets where sha256 = ${sha256}`;
      return rows.length === 0 ? null : { mime: String(rows[0]!.mime), bytes: new Uint8Array(rows[0]!.bytes) };
    },

    async knownTemplateAssets(shas) {
      // Built by hand like getMeals' list: only hex digests reach it.
      const literal = `{${shas.filter((x) => /^[0-9a-f]{64}$/.test(x)).join(",")}}`;
      const rows = await sql`select sha256 from template_assets where sha256 = any(${literal}::text[])`;
      return new Set<string>(rows.map((r: { sha256: string }) => r.sha256));
    },

    async listOnboardingExperiments() {
      const rows = await sql`
        select id, lang, status, rules, variants, created_by, created_at, started_at, stopped_at,
               revision
        from onboarding_experiments order by created_at desc`;
      return rows.map(toOnboardingExperiment);
    },

    async runningOnboardingExperiment(lang) {
      const rows = await sql`
        select id, lang, status, rules, variants, created_by, created_at, started_at, stopped_at,
               revision
        from onboarding_experiments where lang = ${lang} and status = 'running' limit 1`;
      return rows.length === 0 ? null : toOnboardingExperiment(rows[0]!);
    },

    async putOnboardingExperiment(experiment, expectedRevision) {
      // The WHERE on the update is the freeze AND the optimistic guard: a row that left draft —
      // or one a second writer already moved past the revision this put read — ignores the write,
      // and this answers false rather than overwriting it. The insert writes 'draft' LITERALLY:
      // a row born running would skip the one-per-language guard entirely.
      const rows = await sql`
        insert into onboarding_experiments
          (id, lang, status, rules, variants, created_by, created_at, started_at, stopped_at)
        values (${experiment.id}, ${experiment.lang}, 'draft',
          ${experiment.rules}::jsonb, ${experiment.variants}::jsonb, ${experiment.created_by},
          ${experiment.created_at}, ${experiment.started_at}, ${experiment.stopped_at})
        on conflict (id) do update
          set lang = excluded.lang, rules = excluded.rules, variants = excluded.variants,
              revision = onboarding_experiments.revision + 1
          where onboarding_experiments.status = 'draft'
            ${expectedRevision === undefined
              ? sql``
              : sql`and onboarding_experiments.revision = ${expectedRevision}`}
        returning id`;
      return rows.length > 0;
    },

    async startOnboardingExperiment(id) {
      // The "no other experiment runs for this language" check is a state condition and those live
      // in the store's own guarded statements — an engine that read it first would be deciding on
      // a snapshot two starts could share. READ COMMITTED's answer to two concurrent starts is
      // that shared snapshot: both read "nothing running". What decides used to be the partial
      // unique index on (lang) where running — but the loser raising that violation inside the
      // method's transaction aborts the WHOLE transaction, and the catch answering false cannot
      // commit it (calodex_app#3743, #3746): Postgres rolls the commit back itself. So starts for
      // one language are SERIALISED instead, on a transaction-scoped advisory lock keyed by the
      // language: the loser's not-exists then reads the winner's row and answers false off the
      // guard, no error is ever raised, and the commit stands. The lock key derives from the row
      // itself, so a start of an id that does not exist takes no lock and needs none. A collision
      // with another language's key costs a wait, never a wrong answer.
      await sql`
        select pg_advisory_xact_lock(hashtextextended(lang, 3743))
        from onboarding_experiments where id = ${id}`;
      const rows = await sql`
        update onboarding_experiments e
        set status = 'running', started_at = ${new Date(now())}
        where e.id = ${id} and e.status = 'draft'
          and not exists (
            select 1 from onboarding_experiments o
            where o.lang = e.lang and o.status = 'running')
          and exists (
            select 1 from jsonb_array_elements(e.variants) v
            where (v->>'weight')::int > 0)
        returning e.id`;
      return rows.length > 0;
    },

    async stopOnboardingExperiment(id) {
      const rows = await sql`
        update onboarding_experiments
        set status = 'stopped', stopped_at = ${new Date(now())}
        where id = ${id} and status = 'running'
        returning id`;
      return rows.length > 0;
    },

    async onboardingAssignment(userId, experimentId) {
      const rows = await sql`
        select user_id, experiment_id, variant_id, assigned_at
        from onboarding_assignments
        where user_id = ${userId} and experiment_id = ${experimentId}`;
      return rows.length === 0 ? null : toOnboardingAssignment(rows[0]!);
    },

    async putOnboardingAssignment(userId, experimentId, variantId) {
      // STICKY BY THE PRIMARY KEY. The second write to (user, experiment) does not overwrite — it
      // returns the row already there, so two concurrent first requests can never split one user
      // across two variants. The update-then-return shape keeps the answer to one statement.
      const rows = await sql`
        insert into onboarding_assignments (user_id, experiment_id, variant_id, assigned_at)
        values (${userId}, ${experimentId}, ${variantId}, ${new Date(now())})
        on conflict (user_id, experiment_id) do update
          set variant_id = onboarding_assignments.variant_id
        returning user_id, experiment_id, variant_id, assigned_at`;
      return toOnboardingAssignment(rows[0]!);
    },

    async recordOnboardingServed(userId, served) {
      const at = new Date(now());
      // Only the LATEST row may absorb a repeat. Two concurrent first GETs can both miss it and insert
      // twice — a duplicate dated serving, which the journal's match reads the same; accepted.
      await sql`
        with latest as (
          select id, content_version, lang, surface, screens, experiment_id, arm from onboarding_served
          where user_id = ${userId} order by served_at desc, id desc limit 1
        ), moved as (
          update onboarding_served s set last_served_at = ${at}
          from latest l
          where s.id = l.id and l.content_version = ${served.contentVersion} and l.lang = ${served.lang}
            and l.surface = ${served.surface} and l.screens = ${served.screens}::jsonb
            and l.experiment_id is not distinct from ${served.experiment?.id ?? null}
            and l.arm is not distinct from ${served.experiment?.arm ?? null}
          returning s.id
        )
        insert into onboarding_served (user_id, content_version, lang, surface, screens, experiment_id, arm, served_at, last_served_at)
        select ${userId}::uuid, ${served.contentVersion}::int, ${served.lang}, ${served.surface}, ${served.screens}::jsonb,
               ${served.experiment?.id ?? null}, ${served.experiment?.arm ?? null}, ${at}::timestamptz, ${at}::timestamptz
        where not exists (select 1 from moved)`;
    },

    async onboardingServed(userId) {
      const rows = await sql`
        select content_version, lang, surface, screens, served_at, last_served_at, experiment_id, arm
        from onboarding_served where user_id = ${userId}
        order by served_at, id`;
      return rows.map((r: Record<string, unknown>) => ({
        contentVersion: Number(r.content_version),
        lang: r.lang as Lang,
        surface: r.surface as OnboardingSurface,
        screens: json<OnboardingServedRecord["screens"]>(r.screens, {}),
        servedAt: (r.served_at as Date).toISOString(),
        lastServedAt: (r.last_served_at as Date).toISOString(),
        experimentId: (r.experiment_id as string | null) ?? null,
        arm: (r.arm as string | null) ?? null,
      }));
    },

    async onboardingAssignments(experimentId) {
      const rows = await sql`
        select user_id, experiment_id, variant_id, assigned_at
        from onboarding_assignments where experiment_id = ${experimentId}`;
      return rows.map(toOnboardingAssignment);
    },

    async onboardingExperimentFunnel(experimentId, range, staffIds = []) {
      const { from: lo, to: hi } = range;
      const configStaff = uuidArray(staffIds);
      // By ASSIGNMENT, not by the version an event carries — intention to treat. A run whose
      // events name a different revision is "fell back", its own number beside the rate.
      // And only the events inside the experiment's own window count: a run from before the
      // assignment — or, for a stopped experiment, after the stop — is the same user's history,
      // not this arm's result.
      // `range` NARROWS inside that window, never widens it (#2776): the assignment AND its
      // events must each land in it, so the arm's numbers stay the window it ran in.
      const rows = await sql`
        select a.variant_id,
               count(distinct a.user_id)                                         as assigned,
               count(distinct e.session_id)                                      as sessions,
               count(distinct e.session_id)
                 filter (where e.action = 'complete')                            as completed,
               count(distinct e.user_id)
                 filter (where e.action = 'complete')                            as completed_users,
               count(distinct e.session_id)
                 filter (where e.content_version is distinct from a.variant_id)  as fell_back,
               count(distinct a.user_id)
                 filter (where least(u.entitlement_expires_event_at, u.entitlement_lifetime_event_at) >= a.assigned_at) as paid,
               count(distinct e.session_id) filter (where s.web)                 as web_sessions,
               count(distinct e.session_id) filter (where s.web and e.action = 'complete') as web_completed,
               count(distinct e.user_id) filter (where s.web and e.action = 'complete')    as web_completed_users,
               count(distinct e.session_id)
                 filter (where s.web and e.content_version is distinct from a.variant_id)  as web_fell_back,
               count(distinct e.session_id) filter (where not s.web)             as app_sessions,
               count(distinct e.session_id) filter (where not s.web and e.action = 'complete') as app_completed,
               count(distinct e.user_id) filter (where not s.web and e.action = 'complete')    as app_completed_users,
               count(distinct e.session_id)
                 filter (where not s.web and e.content_version is distinct from a.variant_id)  as app_fell_back
        from onboarding_assignments a
        join onboarding_experiments x on x.id = a.experiment_id
        join users u on u.id = a.user_id
        left join onboarding_events e on e.user_id = a.user_id
          and e.at >= a.assigned_at
          and (x.stopped_at is null or e.at <= x.stopped_at)
          and (${lo === null} or e.at >= ${lo})
          and (${hi === null} or e.at <= ${hi})
        -- A row from before the surface column is an app run: no web writer existed then.
        cross join lateral (select e.surface is not distinct from 'web' as web) s
        where a.experiment_id = ${experimentId}
          and not (u.staff or u.tester)
          and a.user_id <> all(${configStaff}::uuid[])
          and (${lo === null} or a.assigned_at >= ${lo})
          and (${hi === null} or a.assigned_at <= ${hi})
        group by a.variant_id`;
      const side = (r: Record<string, unknown>, p: "app" | "web") => ({
        sessions: num(r[`${p}_sessions`]), completed: num(r[`${p}_completed`]),
        completed_users: num(r[`${p}_completed_users`]), fell_back: num(r[`${p}_fell_back`]),
      });
      return rows.map((r: Record<string, unknown>) => ({
        variant_id: num(r.variant_id), assigned: num(r.assigned), sessions: num(r.sessions),
        completed: num(r.completed), completed_users: num(r.completed_users), fell_back: num(r.fell_back),
        paid: num(r.paid), by_surface: { app: side(r, "app"), web: side(r, "web") },
      }));
    },

    async bumpOnboardingContentVersion(floorVersion) {
      // The same counter `putOnboardingContent` writes, with no language attached: an insert that
      // creates the row carries an empty document, which `storedContentSet` reads as "nothing
      // saved" — every language falls back exactly as before the row existed.
      const rows = await sql`
        insert into onboarding_content (id, version, content, updated_at)
        values (1, ${floorVersion}, '{}'::jsonb, now())
        on conflict (id) do update
          set version = greatest(${floorVersion}, onboarding_content.version + 1)
        returning version`;
      return Number(rows[0]!.version);
    },

    // ── The food catalog ────────────────────────────────────────────────────────────────────

    async foodCandidates(words) {
      return foodIndex.candidates(words);
    },
    async refreshFoodIndex() {
      const t0 = Date.now();
      const rows = await sql`select * from food_ref`;
      foodIndex = buildFoodIndex(rows.map(toFoodRef));
      return { rows: foodIndex.size, ms: Date.now() - t0 };
    },
    async searchFoods(query, limit, lang) {
      // `%` and `_` in the needle are literals, not pattern chars — the query is a name fragment,
      // never a LIKE the caller composes. `position` ranks the name the match lands earliest in.
      const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const needle = query.toLowerCase();
      const ws = searchFoodWords(query);
      // A query without any letter or digit asks for nothing — never for every row (calodex#1419).
      if (ws.length === 0) return [];
      // calodex#1424 step 3: a TRANSLATED language adds `names[lang]` as a fourth target — the
      // ONLY folded one (translate() is `foldSearchMarks` in SQL, one alphabet both sides): marks
      // fold on its needle too, so "черный" finds "чёрный" and "platano" finds "plátano". The
      // English targets compare as today — folding them is four translate() calls per row and the
      // scan pays for each. The shorter-name rung measures the SHOWN name. Other languages keep
      // today's statements byte for byte.
      const searchLang = (TRANSLATED_FOOD_LANGS as readonly string[]).includes(lang ?? "") ? lang! : undefined;
      const folded = searchLang === undefined ? undefined : foldSearchMarks(query);
      const likeF = folded === undefined ? undefined : `%${folded.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const needleF = folded?.toLowerCase();
      const wsF = folded === undefined ? [] : searchFoodWords(folded);
      const shownLen = searchLang === undefined ? "length(name)" : "length(coalesce(nullif(names->>$3, ''), name))";
      // One word keeps today's statement byte for byte: the rows it finds and their order do not move.
      if (ws.length === 1) {
        if (searchLang === undefined) {
          const rows = await sql`
            select * from food_ref
            where name ilike ${like} escape '\'
               or coalesce(name_de, '') ilike ${like} escape '\'
               or coalesce(name_en, '') ilike ${like} escape '\'
            order by least(
                nullif(position(${needle} in lower(name)), 0),
                nullif(position(${needle} in lower(coalesce(name_de, ''))), 0),
                nullif(position(${needle} in lower(coalesce(name_en, ''))), 0)
              ), length(name), name
            limit ${limit}`;
          return rows.map(toFoodRef);
        }
        const eng = ["name", "coalesce(name_de, '')", "coalesce(name_en, '')"];
        const pos = ["lower(name)", "lower(coalesce(name_de, ''))", "lower(coalesce(name_en, ''))"];
        const trg = `translate(lower(coalesce(names->>$3, '')), $1, $2)`;
        // calodex#1446 — the word's pair targets and inflection forms widen the match; the
        // singular o/a swap stays off (calodex#1455 — one word has no OTHER word to fire a
        // pair). Each extra carries its own bounded tail between word edges, so it can never
        // land inside another word ("col" in "brócoli"), and it holds no position under the
        // TYPED needle, so every direct hit still ranks ahead.
        const extras = searchWordExtras(needleF!, searchLang);
        const xRe = extras.length === 0 ? null
          : `\\m(${extras.map((e) => `${e}${extraTail(e, searchLang)}\\M`).join("|")})`;
        const rows = await sql.unsafe(
          `select * from food_ref
           where ${eng.map((t) => `${t} ilike $4 escape '\\'`).join(" or ")}
              or ${trg} like $5 escape '\\'
              ${xRe !== null ? `or ${trg} ~* $8` : ""}
           order by least(${pos.map((t) => `nullif(position($6 in ${t}), 0)`).join(", ")},
                      nullif(position($7 in ${trg}), 0)),
             ${shownLen}, name
           limit $${xRe !== null ? 9 : 8}`,
          [SEARCH_FOLD_FROM, SEARCH_FOLD_TO, searchLang, like, likeF!, needle, needleF!, ...(xRe !== null ? [xRe] : []), limit]);
        return rows.map(toFoodRef);
      }
      // calodex#1419 — every query word stands at a word START (\m) inside ONE of the three names,
      // in any order, so the catalogue's "Noun, qualifier" spelling ("Yogurt, Greek") answers a
      // "Greek yogurt" query; the old substring match stays beside it with `or`. Order: a query
      // word starting the name as a whole word, the whole phrase at the start among those, then
      // names holding every word whole ahead of mere word starts, then the shorter name.
      // One word stands for its plural spellings (`searchFoodForms`: potatoes|potatoe|potato),
      // and a plural in the NAME counts as the whole word, so "Eggs boiled" keeps its rank.
      // Words are letters and digits only (`searchFoodWords`), so they enter the patterns bare —
      // and still reach Postgres only as parameters.
      const forms = ws.map(searchFoodForms);
      const formsF = wsF.map(searchFoodForms);
      const o = searchLang === undefined ? 0 : 3;               // translated: $1..$3 fold/lang
      const starts = forms.map((fs) => `\\m(${fs.join("|")})`);          // $o+1 .. $o+n
      const wholes = forms.map((fs) => `\\m(${fs.join("|")})(e?s)?\\M`); // $o+n+1 .. $o+2n
      const pWord = o + 2 * ws.length + 1;                     // begins with a query word, whole
      const pPhrase = o + 2 * ws.length + 2;                   // the phrase, at the start
      const pLike = o + 2 * ws.length + 3;
      const eng = ["name", "coalesce(name_de, '')", "coalesce(name_en, '')"];
      const names = (pred: string) => `((${eng.map((t) => `${t} ${pred}`).join(" or ")}))`;
      const each = (base: number, n: number) => `array[${Array.from({ length: n }, (_, i) => `$${base + i}`).join(",")}]`;
      if (searchLang === undefined) {
        const rows = await sql.unsafe(
          `select * from food_ref
           where ${names(`~* all(${each(o + 1, ws.length)})`)}
              or ${names(`ilike $${pLike} escape '\\'`)}
           order by
             case when ${names(`~* $${pWord}`)} then 0 else 1 end,
             case when ${names(`~* $${pPhrase}`)} then 0 else 1 end,
             case when ${names(`~* all(${each(o + ws.length + 1, ws.length)})`)} then 0 else 1 end,
             ${shownLen}, name
           limit $${pLike + 1}`,
          [...starts, ...wholes, `^(${forms.flat().join("|")})(e?s)?\\M`,
            `^${forms.map((fs) => `\\m(${fs.join("|")})(e?s)?`).join("[^[:alnum:]]+")}`, like, limit],
        );
        return rows.map(toFoodRef);
      }
      // The translated statement: the three English targets keep the raw needle and the raw
      // word patterns (blocks $4.., unchanged); the folded names target gets the folded ones
      // (a second block), so a marked query can never miss an unmarked name and vice versa.
      // The `ilike all` disjunct in front is a pure prefilter: every word that stands at a word
      // start, and every phrase the substring branch finds, is a substring of that same target
      // first — so the ~* ladder and the second translate() run only on rows that can win.
      const trg = `translate(lower(coalesce(names->>$3, '')), $1, $2)`;
      const b2 = pLike + 1;                                      // folded block starts here
      const startsF = formsF.map((fs) => `\\m(${fs.join("|")})`);          // $b2 .. $b2+n
      const wholesF = formsF.map((fs) => `\\m(${fs.join("|")})(e?s)?\\M`); // $b2+n .. $b2+2n
      const pWordF = b2 + 2 * wsF.length;
      const pPhraseF = pWordF + 1;
      const pLikeF = pWordF + 2;
      // calodex#1446 — each folded word's alternation gains its pair targets and inflection
      // stems (`searchWordExtras`): a SECOND starts-pattern per word, so a row matching only
      // through them is tier two — the first ORDER BY key replays the as-typed disjunct and
      // keeps every direct hit above. Each extra is closed by its own bounded tail and a word
      // edge (\M), so a stem can never land inside another word ("higa" in "hígado", "col" in
      // "cola"). The superset opens one alternative per extra, so the prefilter stays a
      // superset of the widened reach too (#1444's bug shape).
      // calodex#1455 — a word's singular o/a swap joins its extras only when ANOTHER word of
      // the query fired a pair: on a pair-less word the swap invents different words
      // ("pato"→"pata", "vino"→"viña"), but a pair like "frijol→judía" needs the adjective
      // beside it to swap too ("negro"→"negra").
      const pairedF = wsF.map((w) => searchPairTargets(w, searchLang).length > 0);
      const extrasF = wsF.map((w, i) => searchWordExtras(w, searchLang, pairedF.some((p, j) => p && j !== i)));
      const startsX = formsF.map((fs, i) =>
        `\\m(${[...fs, ...extrasF[i]!.map((e) => `${e}${extraTail(e, searchLang)}\\M`)].join("|")})`);
      const pStartsX = pLikeF + 1;                               // $pStartsX .. +n
      const pSupR = pStartsX + wsF.length;                       // %word% ilike superset, raw
      const pSupF = pSupR + ws.length;                           // and folded, for the names target
      // The superset's piece for one word is the longest COMMON PREFIX of its searchFoodForms —
      // every spelling the ~* alternatives can match contains it ("potatoes" filters %potato%,
      // so "boiled potato" survives; "%potatoes%" would drop it). Each extra is a stem and its
      // own alternative; an alternative another alternative already covers is dropped.
      const prefixOf = (fs: string[]) =>
        fs.reduce((p, f) => { let i = 0; while (i < p.length && p[i] === f[i]) i++; return p.slice(0, i); });
      const sup = (fs: string[]) => `%${prefixOf(fs)}%`;   // forms are letters and digits — nothing to escape
      const supAltsF = formsF.map((fs, i) =>
        [...new Set([prefixOf(fs), ...extrasF[i]!])]
          .filter((a, j, alts) => !alts.some((b, k) => k !== j && a !== b && a.startsWith(b))));
      let supAt = pSupF;
      const supGroupsF = supAltsF.map((alts) =>
        `(${alts.map(() => `w.trg like $${supAt++}`).join(" or ")})`).join(" and ");
      const pLimit = supAt;
      // calodex#1446 review — the folded name and the as-typed disjunct are each computed ONCE
      // per row, in subqueries the planner may not flatten (`offset 0`): the folded translate
      // per scanned row, the typed-match flag once per row surviving the prefilter. Outer clauses then reference
      // plain columns, so the ladder and the ordering never re-run those expressions.
      const typedMatch = (t: string) => `${names(`~* all(${each(o + 1, ws.length)})`)}
            or ${t} ~* all(${each(b2, wsF.length)})
            or ${names(`ilike $${pLike} escape '\\'`)}
            or ${t} like $${pLikeF} escape '\\'`;
      const stmt = `select * from (
           select w.*, (${typedMatch("w.trg")}) as typed
           from (select *, ${trg} as trg from food_ref offset 0) w
           where (${eng.map((t) => `${t} ilike all(${each(pSupR, ws.length)})`).join(" or ")}
                  or ${supGroupsF})
           offset 0
         ) t
         where (t.typed or t.trg ~* all(${each(pStartsX, wsF.length)}))
         order by
           case when t.typed then 0 else 1 end,
           case when t.typed then 0 else
             (${wsF.map((_, i) => `coalesce(regexp_instr(t.trg, $${pStartsX + i}), 0)`).join(" + ")} + length(t.trg)) end,
           case when ${names(`~* $${pWord}`)} or t.trg ~* $${pWordF} then 0 else 1 end,
           case when ${names(`~* $${pPhrase}`)} or t.trg ~* $${pPhraseF} then 0 else 1 end,
           case when ${names(`~* all(${each(o + ws.length + 1, ws.length)})`)}
                  or t.trg ~* all(${each(b2 + wsF.length, wsF.length)}) then 0 else 1 end,
           ${shownLen}, name
         limit $${pLimit}`;
      const rows = await sql.unsafe(
        stmt,
        [SEARCH_FOLD_FROM, SEARCH_FOLD_TO, searchLang,
          ...starts, ...wholes, `^(${forms.flat().join("|")})(e?s)?\\M`,
          `^${forms.map((fs) => `\\m(${fs.join("|")})(e?s)?`).join("[^[:alnum:]]+")}`, like,
          ...startsF, ...wholesF, `^(${formsF.flat().join("|")})(e?s)?\\M`,
          `^${formsF.map((fs) => `\\m(${fs.join("|")})(e?s)?`).join("[^[:alnum:]]+")}`, likeF!,
          ...startsX,
          ...forms.map(sup), ...supAltsF.flat().map((a) => `%${a}%`), limit],
      );
      return rows.map(toFoodRef);
    },

    async foodById(id) {
      const rows = await sql`select * from food_ref where id = ${id}`;
      return rows[0] ? toFoodRef(rows[0]) : null;
    },

    async offProductByBarcode(barcode) {
      const rows = await sql`select * from off_product where barcode = ${barcode}`;
      return rows[0] ? toOffProduct(rows[0]) : null;
    },

    async putFoodRefs(foodRows) {
      if (foodRows.length === 0) return 0;
      let written = 0;
      // Batches of 500: one statement per food would make the BLS ingest a 7k-round-trip walk.
      for (let i = 0; i < foodRows.length; i += 500) {
        const batch = foodRows.slice(i, i + 500);
        const back = await sql`
          insert into food_ref ${sql(batch as never)}
          on conflict (id) do update set
            source = excluded.source, name = excluded.name,
            name_de = excluded.name_de, name_en = excluded.name_en, names = excluded.names,
            category = excluded.category,
            kcal_per_100g = excluded.kcal_per_100g, protein_g_per_100g = excluded.protein_g_per_100g,
            carbs_g_per_100g = excluded.carbs_g_per_100g, fat_g_per_100g = excluded.fat_g_per_100g,
            satfat_g_per_100g = excluded.satfat_g_per_100g, fiber_g_per_100g = excluded.fiber_g_per_100g,
            sugar_g_per_100g = excluded.sugar_g_per_100g, sodium_mg_per_100g = excluded.sodium_mg_per_100g,
            nutrients = excluded.nutrients, portions = excluded.portions,
            source_url = excluded.source_url, attribution = excluded.attribution,
            updated_at = now()
          returning id`;
        written += back.length;
      }
      // AFTER the writes, not between them: a mid-loop upsert would leave rows in the index the
      // transaction could still roll back (#615 review).
      foodIndex.upsert(foodRows);
      return written;
    },

    async putOffProducts(products) {
      if (products.length === 0) return 0;
      let written = 0;
      for (let i = 0; i < products.length; i += 500) {
        const batch = products.slice(i, i + 500);
        // THE PRECEDENCE RULE, IN THE STATEMENT: a `label-ocr` row is a phone's read of the real
        // package, so a FETCHED row (`off` or a national table's, via the dump or the read-through)
        // may replace it only when the fetched row carries a calorie figure — an empty record
        // never erases a contributed one. `label-ocr` rows always land.
        const back = await sql`
          insert into off_product ${sql(batch as never)}
          on conflict (barcode) do update set
            source = excluded.source, name = excluded.name, brand = excluded.brand,
            serving_g = excluded.serving_g, package_g = excluded.package_g,
            kcal_per_100g = excluded.kcal_per_100g, protein_g_per_100g = excluded.protein_g_per_100g,
            carbs_g_per_100g = excluded.carbs_g_per_100g, fat_g_per_100g = excluded.fat_g_per_100g,
            satfat_g_per_100g = excluded.satfat_g_per_100g, fiber_g_per_100g = excluded.fiber_g_per_100g,
            sugar_g_per_100g = excluded.sugar_g_per_100g, sodium_mg_per_100g = excluded.sodium_mg_per_100g,
            nutriscore = excluded.nutriscore, nova_group = excluded.nova_group,
            ingredients = excluded.ingredients, image_url = excluded.image_url,
            data = excluded.data, updated_at = now()
          where excluded.source = 'label-ocr'
             or off_product.source <> 'label-ocr'
             or excluded.kcal_per_100g is not null
          returning barcode`;
        written += back.length;
      }
      return written;
    },

    async recordOnboardingEvents(userId, events, context) {
      if (events.length === 0) return 0;
      const c = { ...NO_EVENT_CONTEXT, ...context };
      let added = 0;
      // One statement per event rather than a multi-row insert. The batches are small (the app
      // flushes a screen at a time) and `do nothing` per row means one duplicate does not discard
      // the rest of the batch, which a single multi-row insert with a conflict would.
      for (const e of events) {
        const rows = await sql`
          insert into onboarding_events
            (id, user_id, session_id, place, action, content_version, ms, field, value, at, received_at,
             surface, brand, app_version, build, ota_update_id, channel, lang, country, experiment_id, arm, template,
             paywall_offering)
          values (${e.id}, ${userId}, ${e.sessionId}, ${e.place}, ${e.action}, ${e.contentVersion},
                  ${e.ms ?? null}, ${e.field ?? null}, ${e.value ?? null}, ${e.at}, ${new Date(now())},
                  ${c.surface}, ${c.brand}, ${c.app_version}, ${c.build}, ${c.ota_update_id}, ${c.channel},
                  ${c.lang}, ${c.country}, ${c.experiment_id}, ${c.arm}, ${e.template ?? c.template},
                  ${e.paywallOffering ?? c.paywall_offering})
          on conflict (id) do nothing
          returning id`;
        if (rows.length > 0) added++;
      }
      return added;
    },

    async countOnboardedSince(hours) {
      const since = new Date(now() - hours * 60 * 60 * 1000).toISOString();
      const [r] = await sql`select count(*)::int as n from users where onboarded_at >= ${since}`;
      return Number(r?.n ?? 0);
    },

    async onboardingExperimentPlaces(experimentId, range, staffIds = []) {
      const { from: lo, to: hi } = range;
      const configStaff = uuidArray(staffIds);
      // `onboardingExperimentFunnel`'s population and window, grouped by place as `onboardingFunnel`
      // counts it — so a place row is counted the same way on the whole-host funnel and on an arm.
      const rows = await sql`
        select a.variant_id, e.place,
               count(*) filter (where e.action = 'view')::int   as views,
               count(distinct e.session_id) filter (where e.action = 'view')::int as people,
               count(*) filter (where e.action = 'answer')::int as answers,
               count(*) filter (where e.action = 'back')::int   as backs,
               count(*) filter (where e.action = 'reject')::int as rejects,
               percentile_cont(0.5) within group (
                 order by e.ms
               ) filter (where e.action = 'answer' and e.ms is not null) as median_ms
        from onboarding_assignments a
        join onboarding_experiments x on x.id = a.experiment_id
        join onboarding_events e on e.user_id = a.user_id
          -- Only runs that rendered this arm: a fell-back run walked another order (ieat-app#2788).
          and e.content_version = a.variant_id
          and e.at >= a.assigned_at
          and (x.stopped_at is null or e.at <= x.stopped_at)
          and (${lo === null} or e.at >= ${lo})
          and (${hi === null} or e.at <= ${hi})
        where a.experiment_id = ${experimentId}
          and not exists (select 1 from users u where u.id = a.user_id and (u.staff or u.tester))
          and a.user_id <> all(${configStaff}::uuid[])
          and (${lo === null} or a.assigned_at >= ${lo})
          and (${hi === null} or a.assigned_at <= ${hi})
        group by a.variant_id, e.place`;
      return rows.map((r: Record<string, unknown>) => ({
        variant_id: num(r.variant_id),
        place: String(r.place),
        views: num(r.views),
        people: num(r.people),
        answers: num(r.answers),
        backs: num(r.backs),
        rejects: num(r.rejects),
        medianMs: r.median_ms === null || r.median_ms === undefined ? null : Math.round(Number(r.median_ms)),
      }));
    },

    async onboardingFunnel(range, staffIds = [], includeTesters = false, filters: FunnelFilters = {}): Promise<FunnelAggregate> {
      const { from: lo, to: hi } = range;
      const configStaff = uuidArray(staffIds);
      const eq = (v: string | undefined) => v ?? null;
      // `effectiveAcqSource`, over `users u`.
      const effectiveAcq = sql`(case when u.acq_source is not null and u.acq_source <> 'organic' then u.acq_source
        when u.referred_by is not null then 'referral' else u.acq_source end)`;
      // A row with no surface is an app run, as `by_surface` counts it.
      const narrow = sql`
        and (${eq(filters.surface) === null} or coalesce(e.surface, 'app') = ${eq(filters.surface)})
        and (${eq(filters.app_version) === null} or e.app_version = ${eq(filters.app_version)})
        and (${eq(filters.lang) === null} or e.lang = ${eq(filters.lang)})
        and (${eq(filters.country) === null} or e.country = ${eq(filters.country)})
        and (${eq(filters.experiment_id) === null} or e.experiment_id = ${eq(filters.experiment_id)})
        and (${eq(filters.arm) === null} or e.arm = ${eq(filters.arm)})
        and (${eq(filters.acq_source) === null}
             or exists (select 1 from users u where u.id = e.user_id and ${effectiveAcq} = ${eq(filters.acq_source)}))`;
      // A COHORT (ieat-app#3326): a run with any event before the window began earlier, and is out.
      const cohort = sql`
        and (${lo === null} or not exists (select 1 from onboarding_events p
              where p.user_id = e.user_id and p.session_id = e.session_id and p.received_at < ${lo}))`;
      // Staff accounts (admin-flagged) are not users; their runs stay out (#2783).

      const totals = await sql`
        select count(distinct session_id)::int as sessions,
               count(distinct session_id) filter (where action = 'complete')::int as completed
        from onboarding_events e
        where (${lo === null} or received_at >= ${lo}) and (${hi === null} or received_at <= ${hi})
          and not exists (select 1 from users u where u.id = e.user_id and (u.staff or (not ${includeTesters} and u.tester)))
          and e.user_id <> all(${configStaff}::uuid[])
          ${narrow}
          ${cohort}`;

      // `percentile_cont` over the answer rows only — a median that included view events would be
      // measuring nothing, since a view carries no elapsed time.
      const rows = await sql`
        select place,
               count(*) filter (where action = 'view')::int   as views,
               count(distinct session_id) filter (where action = 'view')::int as people,
               count(*) filter (where action = 'answer')::int as answers,
               count(*) filter (where action = 'back')::int   as backs,
               count(*) filter (where action = 'reject')::int as rejects,
               percentile_cont(0.5) within group (
                 order by ms
               ) filter (where action = 'answer' and ms is not null) as median_ms
        from onboarding_events e
        where (${lo === null} or received_at >= ${lo}) and (${hi === null} or received_at <= ${hi})
          and not exists (select 1 from users u where u.id = e.user_id and (u.staff or (not ${includeTesters} and u.tester)))
          and e.user_id <> all(${configStaff}::uuid[])
          ${narrow}
          ${cohort}
        group by place`;

      // REACHED (ieat-app#3339): per run, the furthest screen it SAW in the default order; a step's count is
      // the runs at or past it, so a run whose early screens were never recorded still counts at each one.
      const furthestRows = await sql`
        select at, count(*)::int as n
        from (select max(array_position(${`{${ONBOARDING_PLACES.join(",")}}`}::text[], e.place)) as at
              from onboarding_events e
              where e.action = 'view'
                and (${lo === null} or e.received_at >= ${lo}) and (${hi === null} or e.received_at <= ${hi})
                and not exists (select 1 from users u where u.id = e.user_id and (u.staff or (not ${includeTesters} and u.tester)))
                and e.user_id <> all(${configStaff}::uuid[])
                ${narrow}
                ${cohort}
              group by e.user_id, e.session_id) r
        where at is not null
        group by at`;
      const paywallFirst = await sql`select min(received_at) as at from onboarding_events where place = 'paywall' and action = 'view'`;

      // Conversion to paid (#812), the funnel's last step. The same population and window,
      // joined onto the account's own entitlement record — `users.entitlement_*`, the server's
      // rows only. A run converted when the earliest instant either grant clock holds came at
      // or after the run's first event: a record older than that is a payment this run did not
      // cause. Each grant's clock keeps its LATEST event, so `first_grant` is exactly the first
      // only when nothing newer overwrote it — the caveat `medianMs` carries.
      const paidRows = await sql`
        with runs as (
          select e.user_id, e.session_id, min(e.at) as started,
                 least(u.entitlement_expires_event_at, u.entitlement_lifetime_event_at) as first_grant,
                 bool_or(e.place = 'paywall' and e.action = 'view') as paywall,
                 u.entitlement_trial as trial,
                 u.entitlement_lifetime_product_id as lifetime,
                 coalesce(u.entitlement_lifetime_product_id, u.entitlement_product_id) as product
            from onboarding_events e join users u on u.id = e.user_id
           where (${lo === null} or e.received_at >= ${lo}) and (${hi === null} or e.received_at <= ${hi})
             and not u.staff and (${includeTesters} or not u.tester)
             and e.user_id <> all(${configStaff}::uuid[])
             ${narrow}
             ${cohort}
           group by e.user_id, e.session_id, u.id
        ),
        conv as (
          select product, trial, lifetime, paywall,
                 extract(epoch from (first_grant - started)) * 1000 as delta_ms
            from runs
           where first_grant is not null and first_grant >= started
        )
        select (select percentile_cont(0.5) within group (order by delta_ms) from conv) as median_ms,
               coalesce(product, '') as product, trial, lifetime is not null as is_lifetime,
               count(*)::int as n, (count(*) filter (where paywall))::int as via
          from conv
         group by product, trial, is_lifetime`;

      const dimRows = await sql`
        with ev as (
          select e.user_id, e.surface, e.app_version, e.build, e.lang, e.country, e.experiment_id, e.arm
            from onboarding_events e
           where (${lo === null} or received_at >= ${lo}) and (${hi === null} or received_at <= ${hi})
             and not exists (select 1 from users u where u.id = e.user_id and (u.staff or (not ${includeTesters} and u.tester)))
             and e.user_id <> all(${configStaff}::uuid[])
        )
        select distinct 'surface' as k, coalesce(surface, 'app') as v, null::text as x from ev
        union select 'app_version', app_version, null from ev where app_version is not null
        union select 'build', build, app_version from ev where app_version is not null and build is not null
        union select 'lang', lang, null from ev where lang is not null
        union select 'country', country, null from ev where country is not null
        union select 'acq_source', ${effectiveAcq}, null from users u
          where ${effectiveAcq} is not null and u.id in (select user_id from ev)
        union select 'arm', arm, experiment_id from ev where arm is not null and experiment_id is not null`;
      const dimensions: FunnelDimensions = { surface: [], app_version: [], lang: [], country: [], acq_source: [], arm: [] };
      const armKeys: [string, { experiment_id: string; arm: string }][] = [];
      const builds: Record<string, string[]> = {};
      for (const r of dimRows as { k: string; v: string; x: string | null }[]) {
        if (r.k === "build") (builds[String(r.x)] ??= []).push(r.v);
        else if (r.k === "arm") armKeys.push([`${r.x}\u0000${r.v}`, { experiment_id: String(r.x), arm: r.v }]);
        else dimensions[r.k as FunnelDimension].push(r.v);
      }
      for (const k of FUNNEL_DIMENSIONS) dimensions[k].sort();
      dimensions.arm = armKeys.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);

      for (const v of dimensions.app_version) (builds[v] ??= []).sort();

      return {
        dimensions,
        builds,
        sessions: num(totals[0]?.sessions),
        completed: num(totals[0]?.completed),
        paid: {
          converted: paidRows.reduce((s: number, r: Record<string, unknown>) => s + num(r.n), 0),
          viaPaywall: paidRows.reduce((s: number, r: Record<string, unknown>) => s + num(r.via), 0),
          trial: paidRows.reduce((s: number, r: Record<string, unknown>) => s + (r.trial === true && r.is_lifetime !== true ? num(r.n) : 0), 0),
          // The SQL groups on (product, trial, is_lifetime) so `trial` can be counted; the
          // answer carries (product, lifetime) — the same merge the memory store keys on.
          products: [...paidRows.reduce((m: Map<string, { productId: string; lifetime: boolean; n: number }>, r: Record<string, unknown>) => {
            const key = `${r.is_lifetime === true}|${String(r.product)}`;
            const p = m.get(key);
            if (p) p.n += num(r.n);
            else m.set(key, { productId: String(r.product), lifetime: r.is_lifetime === true, n: num(r.n) });
            return m;
          }, new Map<string, { productId: string; lifetime: boolean; n: number }>()).values()]
            .sort((a, b) => b.n - a.n || a.productId.localeCompare(b.productId)),
          medianMs: paidRows[0]?.median_ms === null || paidRows[0]?.median_ms === undefined
            ? null : Math.round(Number(paidRows[0].median_ms)),
        },
        reached: Object.fromEntries(ONBOARDING_PLACES.map((place, i) => [
          place,
          furthestRows.reduce((s: number, r: Record<string, unknown>) => s + (num(r.at) >= i + 1 ? num(r.n) : 0), 0),
        ])),
        paywallSince: paywallFirst[0]?.at ? new Date(paywallFirst[0].at as string | Date).toISOString() : null,
        rows: rows.map((r: Record<string, unknown>) => ({
          place: String(r.place),
          views: num(r.views),
          people: num(r.people),
          answers: num(r.answers),
          backs: num(r.backs),
          rejects: num(r.rejects),
          medianMs: r.median_ms === null || r.median_ms === undefined ? null : Math.round(Number(r.median_ms)),
        })),
      };
    },

    async adminOnboardingFlow(query) {
      const { userId, range, staffIds = [], cursor, limit, leftAt, includeTesters = false, filters = {} } = query;
      const { from: lo, to: hi } = range;
      const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
      const toAccount = (r: Record<string, unknown>, exitOfferBoughtAt: unknown = null, events?: AdminOnboardingEvent[]): AdminOnboardingAccount => {
        const hasRecord = r.entitlement_event_at !== null && r.entitlement_event_at !== undefined;
        return {
          userId: String(r.user_id),
          lang: String(r.lang),
          country: (r.country as string | null) ?? null,
          startedAt: iso(r.started_at),
          lastPlace: (r.last_place as string | null) ?? null,
          sessions: num(r.sessions),
          completed: r.completed === true,
          sawPaywallAt: iso(r.paywall_at),
          paywallResult: (r.paywall_result as string | null) ?? null,
          exitOfferSeen: r.exit_offer_seen === true,
          exitOfferSeenAt: iso(r.exit_offer_seen_at),
          exitOfferBoughtAt: iso(exitOfferBoughtAt),
          entitledAt: hasRecord ? iso(r.first_grant) : null,
          entitlement: !hasRecord ? null : {
            expiresAt: iso(r.entitlement_expires_at),
            lifetimeProductId: (r.entitlement_lifetime_product_id as string | null) ?? null,
            productId: (r.entitlement_product_id as string | null) ?? "",
            eventAt: iso(r.entitlement_event_at)!,
            trial: r.entitlement_trial === true,
            ...(r.entitlement_sandbox === true ? { sandbox: true } : {}),
          },
          bonusUntil: iso(r.bonus_until),
          bankedDays: num(r.referral_banked_days ?? 0),
          channel: parseChannel(r.channel),
          ...(events === undefined ? {} : { events }),
        };
      };

      // The purchase half is RevenueCat's own log, not a client answer: a web checkout has no
      // client left to report success, and an iOS client event is evidence rather than proof.
      const exitPurchaseTimes = async (ids: string[]): Promise<Map<string, unknown>> => {
        if (ids.length === 0) return new Map();
        const rows = await sql`
          select user_id, min(event_at) as at
            from revenuecat_events
           where user_id = any(${uuidArray(ids)}::uuid[])
             and presented_offering_id = 'exit_offer'
             and type in ('INITIAL_PURCHASE', 'NON_RENEWING_PURCHASE')
           group by user_id`;
        return new Map(rows.map((r: Record<string, unknown>) => [String(r.user_id), r.at]));
      };

      const eq = (v: string | undefined) => v ?? null;
      const effectiveAcq = sql`(case when u.acq_source is not null and u.acq_source <> 'organic' then u.acq_source
        when u.referred_by is not null then 'referral' else u.acq_source end)`;
      const narrow = sql`
        and (${eq(filters.surface) === null} or coalesce(e.surface, 'app') = ${eq(filters.surface)})
        and (${eq(filters.app_version) === null} or e.app_version = ${eq(filters.app_version)})
        and (${eq(filters.lang) === null} or e.lang = ${eq(filters.lang)})
        and (${eq(filters.country) === null} or e.country = ${eq(filters.country)})
        and (${eq(filters.experiment_id) === null} or e.experiment_id = ${eq(filters.experiment_id)})
        and (${eq(filters.arm) === null} or e.arm = ${eq(filters.arm)})
        and (${eq(filters.acq_source) === null} or ${effectiveAcq} = ${eq(filters.acq_source)})`;

      if (userId !== undefined) {
        // ONE account, scoped by the argument — a staff account named outright is answered too.
        // A client-supplied id: absent, not a type error at the column (the memory store says empty).
        if (!UUID.test(userId)) return { rows: [], nextCursor: null };
        const summary = await sql`
          select u.id as user_id, u.lang, u.country,
                 u.entitlement_expires_at, u.entitlement_product_id, u.entitlement_event_at,
                 u.entitlement_lifetime_product_id, u.entitlement_trial, u.entitlement_sandbox, u.channel,
                 u.bonus_until, u.referral_banked_days,
                 least(u.entitlement_expires_event_at, u.entitlement_lifetime_event_at) as first_grant,
                 min(e.at) as started_at,
                 count(distinct e.session_id)::int as sessions,
                 bool_or(e.action = 'complete') as completed,
                 min(e.at) filter (where e.action = 'view' and e.place in ('summary','health','paywall')) as paywall_at,
                 (array_agg(e.value order by e.at desc, e.received_at desc, e.id desc)
                    filter (where e.place = 'paywall' and e.value is not null))[1] as paywall_result,
                 coalesce(bool_or(e.place = 'paywall_offer'
                    or (e.place = 'paywall' and e.paywall_offering = 'exit_offer')), false) as exit_offer_seen,
                 min(e.at) filter (where e.place = 'paywall_offer'
                    or (e.place = 'paywall' and e.paywall_offering = 'exit_offer')) as exit_offer_seen_at,
                 (array_agg(e.place order by e.at desc, e.received_at desc, e.id desc))[1] as last_place
            from users u left join onboarding_events e
              on e.user_id = u.id
             and (${lo === null} or e.received_at >= ${lo})
             and (${hi === null} or e.received_at <= ${hi})
           where u.id = ${userId}
           group by u.id`;
        if (summary.length === 0) return { rows: [], nextCursor: null };
        const events = await sql`
          select session_id, place, action, content_version, ms, field, value, at,
                 surface, brand, app_version, build, ota_update_id, channel, lang, country, experiment_id, arm, template,
                 paywall_offering
            from onboarding_events
           where user_id = ${userId}
             and (${lo === null} or received_at >= ${lo}) and (${hi === null} or received_at <= ${hi})
           order by at asc, received_at asc, id asc`;
        const exitBuys = await exitPurchaseTimes([userId]);
        return {
          rows: [toAccount(summary[0] as Record<string, unknown>, exitBuys.get(userId) ?? null, events.map((r: Record<string, unknown>) => ({
            sessionId: String(r.session_id), place: String(r.place), action: String(r.action),
            ms: r.ms === null || r.ms === undefined ? null : num(r.ms),
            field: (r.field as string | null) ?? null, value: (r.value as string | null) ?? null,
            contentVersion: num(r.content_version),
            at: iso(r.at)!,
            context: Object.fromEntries(ONBOARDING_EVENT_CONTEXT_KEYS.map((k) => [k, r[k] ?? null])) as NullableEventContext,
          })))],
          nextCursor: null,
        };
      }

      // The admin's list: the same population and window as `onboardingFunnel`, one row per
      // account, newest start first, keyset-paged on (started, user_id). A malformed cursor is
      // an empty page, never a 500 at the cast — `adminListUsers`'s rule, one check further.
      const bounded = Math.min(Math.max(1, Math.trunc(Number.isFinite(limit) ? limit! : 50)), 200);
      const configStaff = uuidArray(staffIds);
      const curAt = cursor === undefined ? null : cursor.slice(0, cursor.lastIndexOf("~"));
      const curId = cursor === undefined ? null : cursor.slice(cursor.lastIndexOf("~") + 1);
      if (cursor !== undefined && (curAt === null || curId === null
        || !Number.isFinite(Date.parse(curAt)) || !UUID.test(curId))) {
        return { rows: [], nextCursor: null };
      }

      const rows = await sql`
        select e.user_id, u.lang, u.country,
               u.entitlement_expires_at, u.entitlement_product_id, u.entitlement_event_at,
               u.entitlement_lifetime_product_id, u.entitlement_trial, u.entitlement_sandbox, u.channel,
               u.bonus_until, u.referral_banked_days,
               least(u.entitlement_expires_event_at, u.entitlement_lifetime_event_at) as first_grant,
               min(e.at) as started_at,
               count(distinct e.session_id)::int as sessions,
               bool_or(e.action = 'complete') as completed,
               min(e.at) filter (where e.action = 'view' and e.place in ('summary','health','paywall')) as paywall_at,
               (array_agg(e.value order by e.at desc, e.received_at desc, e.id desc)
                  filter (where e.place = 'paywall' and e.value is not null))[1] as paywall_result,
               coalesce(bool_or(e.place = 'paywall_offer'
                  or (e.place = 'paywall' and e.paywall_offering = 'exit_offer')), false) as exit_offer_seen,
               min(e.at) filter (where e.place = 'paywall_offer'
                  or (e.place = 'paywall' and e.paywall_offering = 'exit_offer')) as exit_offer_seen_at,
               (array_agg(e.place order by e.at desc, e.received_at desc, e.id desc))[1] as last_place
          from onboarding_events e join users u on u.id = e.user_id
         where (${lo === null} or e.received_at >= ${lo}) and (${hi === null} or e.received_at <= ${hi})
           and not u.staff and (${includeTesters} or not u.tester)
           and e.user_id <> all(${configStaff}::uuid[])
           ${narrow}
           and (${lo === null} or not exists (select 1 from onboarding_events p
                 where p.user_id = e.user_id and p.session_id = e.session_id and p.received_at < ${lo}))
         group by e.user_id, u.id
        having (${leftAt === undefined} or (
                 (array_agg(e.place order by e.at desc, e.received_at desc, e.id desc))[1] = ${leftAt ?? ""}
                 and not bool_or(e.action = 'complete')))
           and (${cursor === undefined} or (min(e.at), e.user_id) < (${curAt}::timestamptz, ${curId}::uuid))
         order by min(e.at) desc, e.user_id desc
         limit ${bounded + 1}`;

      const page = rows.slice(0, bounded);
      const last = page[page.length - 1] as Record<string, unknown> | undefined;
      const exitBuys = await exitPurchaseTimes(page.map((r: Record<string, unknown>) => String(r.user_id)));
      return {
        rows: page.map((r: Record<string, unknown>) => toAccount(r, exitBuys.get(String(r.user_id)) ?? null)),
        nextCursor: rows.length > bounded && last ? `${iso(last.started_at)}~${last.user_id}` : null,
      };
    },

    async insertMeal(m) {
      // The jsonb columns bind as OBJECTS — `JSON.stringify` stored their text as jsonb strings; see `putNotificationCopy`.
      const rows = await sql`
        insert into meals (id, user_id, ts, date, is_food, items, kcal, protein_g, carbs_g, fat_g,
                           satfat_g, fiber_g, sugar_g, sodium_mg, verdicts, confidence, notes,
                           corrected, model, question, label, portions, photo_compression, photo_max_edge, logged_zone)
        values (${m.id}, ${m.user_id}, ${m.ts}, ${m.date}, ${m.isFood},
                ${m.items}, ${m.kcal}, ${m.protein_g}, ${m.carbs_g}, ${m.fat_g},
                ${m.satfat_g}, ${m.fiber_g}, ${m.sugar_g}, ${m.sodium_mg},
                ${m.verdicts}, ${m.confidence}, ${m.notes}, ${m.corrected},
                ${m.model}, ${m.question ?? null}, ${m.label ?? null}, ${m.portions ?? null},
                ${m.photo_compression ?? null}, ${m.photo_max_edge ?? null}, ${m.logged_zone ?? null})
        on conflict (id) do nothing returning id`;
      return rows.length > 0;
    },

    async getMeals(userId, mealIds) {
      if (mealIds.length === 0) return [];
      // Scoped exactly like getMeal; the id list only narrows within this user's rows.
      // Bun.sql sends a JS array as a bare comma list, which Postgres rejects as an array literal;
      // the literal is built by hand. Only UUIDs reach it: the ids came out of this store.
      const literal = `{${mealIds.filter((id) => UUID.test(id)).join(",")}}`;
      const rows = await sql`select * from meals where user_id = ${userId} and id = any(${literal}::uuid[])`;
      const restrictions = await restrictionsOf(userId);
      return rows.map((r: MealRow) => toMeal(r, restrictions));
    },

    async getMeal(userId, mealId) {
      // A client-supplied id: absent, not a type error at the column (the memory store says null).
      if (!UUID.test(mealId)) return null;
      // Never widen this beyond `id = ? and user_id = ?`.
      const rows = await sql`select * from meals where id = ${mealId} and user_id = ${userId}`;
      return rows.length > 0 ? toMeal(rows[0], await restrictionsOf(userId)) : null;
    },

    async deleteMeal(userId, mealId) {
      if (!UUID.test(mealId)) return false;
      // `meal_photos.meal_id` cascades from `meals`, so the photos go with the row.
      const rows = await sql`delete from meals where id = ${mealId} and user_id = ${userId} returning id`;
      // What a person deletes in the app is gone, the copy an assistant's change left included.
      await sql`delete from mcp_undo where meal_id = ${mealId} and user_id = ${userId}`;
      return rows.length > 0;
    },

    async getMealVersioned(userId, mealId) {
      if (!UUID.test(mealId)) return null;
      const rows = await sql`select * from meals where id = ${mealId} and user_id = ${userId}`;
      return rows.length > 0
        ? { ...toMeal(rows[0], await restrictionsOf(userId)), version: num(rows[0].version) }
        : null;
    },

    async updateMeal(userId, mealId, patch: MealPatch) {
      const out = await writeMeal(userId, mealId, patch, null);
      return out === "conflict" ? null : out;
    },

    async updateMealIfVersion(userId, mealId, patch: MealPatch, version: number, undo) {
      if (undo === undefined || !UUID.test(mealId)) return writeMeal(userId, mealId, patch, version);
      return await inTx(async (tx) => {
        // Locked, so the version copied is the version written and an app delete waits for both.
        await tx`
          insert into mcp_undo (id, connection_id, user_id, meal_id, before, after_version, expires_at)
          select ${undo.id}, ${undo.connectionId}, m.user_id, m.id, to_jsonb(m), m.version + 1, ${new Date(undo.expiresAt)}
          from meals m where m.id = ${mealId} and m.user_id = ${userId} and m.version = ${version} for update`;
        return writeMeal(userId, mealId, patch, version);
      });
    },

    async mealsForDate(userId, date) {
      const rows = await sql`
        select * from meals where user_id = ${userId} and date = ${date} order by ts asc`;
      const restrictions = await restrictionsOf(userId);
      return rows.map((r: MealRow) => ({ ...toMeal(r, restrictions), version: Number(r.version) }));
    },

    async mealMirrorRows(userId, from, to) {
      const rows = await sql`
        select id, date, version, ts, logged_zone, kcal, protein_g, carbs_g, fat_g,
               satfat_g, fiber_g, sugar_g, sodium_mg
        from meals where user_id = ${userId} and date >= ${from} and date <= ${to}
        order by date, id`;
      return rows.map((r: Record<string, unknown>): MealMirrorRow => ({
        id: String(r.id),
        version: num(r.version),
        ts: new Date(r.ts as string).toISOString(),
        date: String(r.date),
        logged_zone: (r.logged_zone ?? null) as string | null,
        kcal: num(r.kcal),
        protein_g: num(r.protein_g),
        carbs_g: num(r.carbs_g),
        fat_g: num(r.fat_g),
        satfat_g: num(r.satfat_g),
        fiber_g: num(r.fiber_g),
        sugar_g: num(r.sugar_g),
        sodium_mg: num(r.sodium_mg),
      }));
    },

    async mealDates(userId, mealIds) {
      if (mealIds.length === 0) return [];
      // The same hand-built literal as getMeals: only UUIDs reach the cast — a malformed id is
      // dropped here too, because the ROUTE refusing it is what keeps a typo from reading as
      // "deleted". The uuid cast itself is case-insensitive, which the port promises.
      const literal = `{${mealIds.filter((id) => UUID.test(id)).join(",")}}`;
      const rows = await sql`select id, date from meals where user_id = ${userId} and id = any(${literal}::uuid[])`;
      return rows.map((r: Record<string, unknown>) => ({ id: String(r.id), date: String(r.date) }));
    },

    async mealsSince(userId, from, to, limit) {
      const rows = await sql`
        select * from meals where user_id = ${userId} and date >= ${from} and date <= ${to}
        order by date desc, ts desc limit ${Math.max(0, limit)}`;
      const restrictions = await restrictionsOf(userId);
      return rows.map((r: MealRow) => toMeal(r, restrictions));
    },

    async putPhotos(userId, mealId, input) {
      if (input.length === 0) return;
      await inTx(async (tx) => {
        const owned = await tx`select 1 from meals where id = ${mealId} and user_id = ${userId}`;
        if (owned.length === 0) return;
        for (const [i, p] of input.entries()) {
          await tx`
            insert into meal_photos (id, meal_id, user_id, position, mime, bytes)
            values (${crypto.randomUUID()}, ${mealId}, ${userId}, ${i}, ${p.mime}, ${Buffer.from(p.bytes)})
            on conflict (meal_id, position) do nothing`;
        }
        await tx`
          update meals set photos = (select count(*) from meal_photos where meal_id = ${mealId})
          where id = ${mealId} and user_id = ${userId}`;
      });
    },
    async appendPhotos(userId, mealId, input, compression, maxEdge) {
      // A CLIENT-SUPPLIED ID, so the same guard `getMeal` and `updateMeal` carry: absent, not a
      // type error at the column. Without it Postgres raises 22P02 on anything that is not a UUID
      // and the route answers 500 to what is really "no such meal".
      if (!UUID.test(mealId)) return 0;
      // One transaction, and the next position is read INSIDE it: two attaches racing would
      // otherwise compute the same offset and one would lose to `on conflict do nothing`, dropping
      // a photo the user watched being taken.
      return await inTx(async (tx) => {
        const owned = await tx`select 1 from meals where id = ${mealId} and user_id = ${userId} for update`;
        if (owned.length === 0) return 0;
        const held = await tx`select coalesce(max(position) + 1, 0) as next from meal_photos where meal_id = ${mealId}`;
        let next = Number(held[0]?.next ?? 0);
        for (const p of input) {
          await tx`
            insert into meal_photos (id, meal_id, user_id, position, mime, bytes)
            values (${crypto.randomUUID()}, ${mealId}, ${userId}, ${next++}, ${p.mime}, ${Buffer.from(p.bytes)})`;
        }
        if (compression !== undefined) {
          // The appended angles were compressed to it — the row's value is the LAST send's.
          await tx`
            update meals set photo_compression = ${compression}
            where id = ${mealId} and user_id = ${userId}`;
        }
        if (maxEdge !== undefined) {
          await tx`
            update meals set photo_max_edge = ${maxEdge}
            where id = ${mealId} and user_id = ${userId}`;
        }
        const counted = await tx`
          update meals set photos = (select count(*) from meal_photos where meal_id = ${mealId})
          where id = ${mealId} and user_id = ${userId} returning photos`;
        return Number(counted[0]?.photos ?? 0);
      });
    },

    async getPhotos(userId, mealId) {
      const rows = await sql`
        select position, mime, bytes from meal_photos
        where meal_id = ${mealId} and user_id = ${userId} order by position asc`;
      return rows.map((r: Record<string, unknown>) => toPhoto(r));
    },

    async getPhoto(userId, mealId, position) {
      const rows = await sql`
        select position, mime, bytes from meal_photos
        where meal_id = ${mealId} and user_id = ${userId} and position = ${position}`;
      return rows.length > 0 ? toPhoto(rows[0]) : null;
    },

    async totalsSince(userId, since) {
      const rows = await sql`
        select date, sum(kcal) as kcal, sum(protein_g) as protein_g,
               sum(carbs_g) as carbs_g, sum(fat_g) as fat_g, sum(satfat_g) as satfat_g,
               bool_or(confidence = 'low' and not corrected) as guessed
        from meals where user_id = ${userId} and date >= ${since}
        group by date order by date desc`;
      return rows.map((r: Record<string, unknown>): DayTotals => ({
        date: String(r.date), kcal: num(r.kcal), protein_g: num(r.protein_g),
        carbs_g: num(r.carbs_g), fat_g: num(r.fat_g), satfat_g: num(r.satfat_g),
        guessed: r.guessed === true,
      }));
    },

    async putWeight(userId, date, kg) {
      await sql`
        insert into weights (user_id, date, kg) values (${userId}, ${date}, ${kg})
        on conflict (user_id, date) do update set kg = excluded.kg, updated_at = now()`;
    },

    async deleteWeight(userId, date) {
      const rows = await sql`delete from weights where user_id = ${userId} and date = ${date} returning date`;
      return rows.length > 0;
    },

    async milestoneMeals(userId) {
      const rows = await sql`select * from meals where user_id = ${userId} order by ts asc`;
      const restrictions = await restrictionsOf(userId);
      return rows.map((r: MealRow & { created_at?: unknown }) => ({
        meal: toMeal(r, restrictions),
        createdAt: new Date((r.created_at ?? r.ts) as string).toISOString(),
      }));
    },

    async getMilestones(userId) {
      const rows = await sql`select badge_id, earned_at, seen_at from milestones where user_id = ${userId} order by earned_at, badge_id`;
      return rows.map((r: Record<string, unknown>) => ({
        badge_id: String(r.badge_id),
        earned_at: new Date(r.earned_at as string).toISOString(),
        seen_at: r.seen_at ? new Date(r.seen_at as string).toISOString() : null,
      }));
    },

    async earnMilestones(userId, ids, at) {
      for (const id of ids) {
        await sql`insert into milestones (user_id, badge_id, earned_at) values (${userId}, ${id}, ${at}) on conflict do nothing`;
      }
    },

    async seeMilestones(userId, ids, at) {
      for (const id of ids) {
        await sql`update milestones set seen_at = ${at} where user_id = ${userId} and badge_id = ${id} and seen_at is null`;
      }
    },

    async closedDayEvaluatedOn(userId) {
      const rows = await sql`select closed_day_evaluated from users where id = ${userId}`;
      return rows.length === 0 ? null : (rows[0]!.closed_day_evaluated as string | null);
    },

    async stampClosedDayEvaluated(userId, day) {
      await sql`update users set closed_day_evaluated = ${day} where id = ${userId}`;
    },

    async weightsSince(userId, since) {
      const rows = await sql`
        select date, kg from weights
        where user_id = ${userId} and date >= ${since}
        order by date desc`;
      return rows.map((r: Record<string, unknown>) => ({ date: String(r.date), kg: num(r.kg) }));
    },

    async saveMeal(userId, row) {
      // `items` bound as the object — see `insertMeal` for why `JSON.stringify` stored text.
      const rows = await sql`
        insert into saved_meals (id, user_id, source_meal_id, name, items, kcal, protein_g, carbs_g, fat_g,
                                 satfat_g, fiber_g, sugar_g, sodium_mg)
        values (${row.id}, ${userId}, ${row.source_meal_id}, ${row.name}, ${row.items}, ${row.kcal},
                ${row.protein_g}, ${row.carbs_g}, ${row.fat_g}, ${row.satfat_g}, ${row.fiber_g},
                ${row.sugar_g}, ${row.sodium_mg})
        on conflict (user_id, source_meal_id) do update set user_id = saved_meals.user_id
        returning *`;
      return savedMealFrom(rows[0] as Record<string, unknown>);
    },

    async listSavedMeals(userId) {
      const rows = await sql`
        select * from saved_meals where user_id = ${userId} order by created_at desc, id`;
      return rows.map((r: Record<string, unknown>) => savedMealFrom(r));
    },

    async getSavedMeal(userId, id) {
      const rows = await sql`select * from saved_meals where id = ${id} and user_id = ${userId}`;
      return rows[0] ? savedMealFrom(rows[0] as Record<string, unknown>) : null;
    },

    async deleteSavedMeal(userId, id) {
      const rows = await sql`delete from saved_meals where id = ${id} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async recordPortionCorrections(userId, rows) {
      // One statement per row, as `recordOnboardingEvents` does: an edit corrects a handful of
      // items at most. A zero before is a division by zero rather than a small portion, and is
      // refused here as well as at the call site so no such row can exist to poison a median. The
      // memory store refuses it identically.
      for (const r of rows) {
        if (!(r.grams_before > 0)) continue;
        await sql`
          insert into portion_corrections (id, user_id, name_en, grams_before, grams_after)
          values (${crypto.randomUUID()}, ${userId}, ${r.name_en}, ${r.grams_before}, ${r.grams_after})`;
      }
    },

    async portionPriors(userId, minCount, limit) {
      const rows = await sql`
        select name_en, grams_before, grams_after from portion_corrections
        where user_id = ${userId} order by created_at desc limit ${PORTION_PRIOR_ROWS}`;
      return portionPriorsFrom(rows.map((r: Record<string, unknown>): PortionCorrection => ({
        name_en: String(r.name_en),
        grams_before: num(r.grams_before),
        grams_after: num(r.grams_after),
      })), minCount, limit);
    },

    async putPending(p: PendingMeal) {
      // `analysis` bound as the object — see `insertMeal` for why `JSON.stringify` stored text.
      await sql`
        insert into pendings (id, user_id, analysis, date, expires_at, captured_at, held_client_id)
        select ${p.id}, ${p.userId}, ${p.analysis}, ${p.date}, ${new Date(p.expiresAt).toISOString()},
          ${p.capturedAt === undefined ? null : new Date(p.capturedAt).toISOString()}, ${p.heldClientId ?? null}
        where not exists (select 1 from meals where id = ${p.id} and user_id = ${p.userId})`;
    },

    async updatePending(userId, p: PendingMeal) {
      const rows = await sql`
        update pendings
        set analysis = ${p.analysis}, expires_at = ${new Date(p.expiresAt).toISOString()}
        where id = ${p.id} and user_id = ${userId} and expires_at > ${new Date(now())}
        returning id`;
      return rows.length > 0;
    },

    async setPendingDate(userId, pendingId, date) {
      if (!UUID.test(pendingId)) return false;
      const rows = await sql`
        update pendings set date = ${date}
        where id = ${pendingId} and user_id = ${userId} and expires_at > ${new Date(now())}
        returning id`;
      return rows.length > 0;
    },

    async getPending(userId, pendingId) {
      if (!UUID.test(pendingId)) return null;
      // Expiry is in the WHERE, so a read never deletes (#2695): `pruneExpiredPendings` is the sweep.
      const rows = await sql`
        select * from pendings
        where id = ${pendingId} and user_id = ${userId} and expires_at > ${new Date(now())}`;
      if (rows.length === 0) return null;
      const r = rows[0];
      const expiresAt = new Date(r.expires_at as string).getTime();
      return {
        id: String(r.id), userId: String(r.user_id),
        analysis: json<PendingMeal["analysis"]>(r.analysis, {} as PendingMeal["analysis"]), date: String(r.date), expiresAt,
        ...(r.captured_at ? { capturedAt: new Date(r.captured_at as string).toISOString() } : {}),
        ...(r.held_client_id ? { heldClientId: String(r.held_client_id) } : {}),
      };
    },

    async pendingsFor(userId) {
      const rows = await sql`
        select * from pendings where user_id = ${userId} and expires_at > ${new Date(now())}
        order by expires_at`;
      return rows.map((r: Record<string, unknown>): PendingMeal => ({
        id: String(r.id), userId: String(r.user_id),
        analysis: json<PendingMeal["analysis"]>(r.analysis, {} as PendingMeal["analysis"]), date: String(r.date),
        expiresAt: new Date(r.expires_at as string).getTime(),
        ...(r.captured_at ? { capturedAt: new Date(r.captured_at as string).toISOString() } : {}),
        ...(r.held_client_id ? { heldClientId: String(r.held_client_id) } : {}),
      }));
    },

    async pruneExpiredPendings() {
      const rows = await sql`delete from pendings where expires_at <= ${new Date(now())} returning id`;
      return rows.length;
    },

    async dropPending(userId, pendingId) {
      if (!UUID.test(pendingId)) return false;
      const rows = await sql`delete from pendings where id = ${pendingId} and user_id = ${userId} and expires_at > ${new Date(now())} returning id`;
      return rows.length > 0;
    },

    async landPending(userId, meal) {
      if (!(await methods.dropPending(userId, meal.id))) return false;
      await sql`delete from pendings where user_id = ${userId} and held_client_id is null`;
      return await methods.insertMeal(meal);
    },

    async putPairingCode(userId, codeHash, expiresAt) {
      // The account's previous code AND every expired one, in the statement before the insert.
      // Minting is rare enough to afford the sweep and there is no scheduler in this process --
      // the same bargain `issueToken` makes with the tokens table.
      //
      // AND EXPLICITLY UNSCOPED, for the same reason that one is. This method runs inside the
      // minting user's scope, so under the policies the `expires_at <=` half could only ever match
      // that user's own rows -- every other account's expired code would survive forever, in a
      // table whose only sweep is this line. The `user_id =` half is scoped by its own predicate
      // and does not stop being so here.
      await unscoped(async () => await sql`delete from pairing_codes
                where user_id = ${userId} or expires_at <= ${new Date(now())}`);
      await sql`insert into pairing_codes (code_hash, user_id, expires_at)
                values (${codeHash}, ${userId}, ${new Date(expiresAt)})`;
    },

    async claimPairingCode(codeHash) {
      // The delete is unconditional and the EXPIRY decides what it returns. One statement means
      // exactly one caller can win the row, which is the single-use guarantee; taking the expired
      // row out on the way past is what stops a backwards clock reviving it.
      const rows = await sql`
        delete from pairing_codes where code_hash = ${codeHash} returning user_id, expires_at`;
      if (rows.length === 0) return null;
      return new Date(rows[0].expires_at as string).getTime() > now() ? String(rows[0].user_id) : null;
    },

    async putMcpCode(userId, codeHash, c) {
      // The sweep is every account's, so it leaves this user's scope — see `putPairingCode`.
      await unscoped(async () => await sql`delete from mcp_codes where expires_at <= ${new Date(now())}`);
      await sql`insert into mcp_codes (code_hash, user_id, client_id, client_name, redirect_uri, challenge, expires_at)
                values (${codeHash}, ${userId}, ${c.clientId}, ${c.clientName}, ${c.redirectUri}, ${c.challenge}, ${new Date(c.expiresAt)})`;
    },

    async spendMcpCode(codeHash) {
      const [r] = await sql`delete from mcp_codes where code_hash = ${codeHash} returning *`;
      if (r === undefined) return null;
      const expiresAt = new Date(r.expires_at as string).getTime();
      if (expiresAt <= now()) return null;
      return {
        userId: String(r.user_id), clientId: String(r.client_id), clientName: String(r.client_name),
        redirectUri: String(r.redirect_uri), challenge: String(r.challenge), expiresAt,
      };
    },

    async openMcpConnection(userId, grant, tokens) {
      const id = crypto.randomUUID();
      const at = new Date(now());
      return await inTx(async (tx) => {
        await tx`insert into mcp_connections (id, user_id, client_id, client_name, created_at, last_used_at)
                 values (${id}, ${userId}, ${grant.clientId}, ${grant.clientName}, ${at}, ${at})`;
        await insertMcpTokens(tx, userId, id, tokens);
        return id;
      });
    },

    async refreshMcpConnection(refreshHash, clientId, tokens, graceMs) {
      return await inTx(async (tx) => {
        // The CONNECTION is locked, so two uses of one refresh token are judged one after the other.
        const [c] = await tx`
          select c.id, c.user_id from mcp_connections c
          where c.client_id = ${clientId}
            and c.id = (select connection_id from mcp_tokens where token_hash = ${refreshHash} and kind = 'refresh')
          for update`;
        if (c === undefined) return null;
        const [t] = await tx`select expires_at, spent_at from mcp_tokens where token_hash = ${refreshHash}`;
        if (t === undefined || new Date(t.expires_at as string).getTime() <= now()) return null;
        if (t.spent_at !== null && now() - new Date(t.spent_at as string).getTime() > graceMs) {
          await tx`delete from mcp_connections where id = ${c.id}`;
          return null;
        }
        const at = new Date(now());
        // A first use spends every sibling a repeat inside the grace left behind, so two holders of one
        // token cannot both go on: whoever comes second is a reuse. A repeat itself spends nothing.
        if (t.spent_at === null) {
          await tx`update mcp_tokens set spent_at = ${at} where connection_id = ${c.id} and kind = 'refresh' and spent_at is null`;
        }
        await tx`update mcp_connections set last_used_at = ${at} where id = ${c.id}`;
        await insertMcpTokens(tx, String(c.user_id), String(c.id), tokens);
        return { userId: String(c.user_id), connectionId: String(c.id), clientId };
      });
    },

    async mcpAccess(accessHash) {
      const [r] = await sql`
        select c.id, c.user_id, c.client_id, c.last_used_at
        from mcp_tokens t join mcp_connections c on c.id = t.connection_id
        where t.token_hash = ${accessHash} and t.kind = 'access' and t.expires_at > ${new Date(now())}`;
      if (r === undefined) return null;
      if (now() - new Date(r.last_used_at as string).getTime() >= MCP_USED_REFRESH_MS) {
        await sql`update mcp_connections set last_used_at = ${new Date(now())} where id = ${r.id}`;
      }
      return { userId: String(r.user_id), connectionId: String(r.id), clientId: String(r.client_id) };
    },

    async mcpConnections(userId) {
      const rows = await sql`
        select * from mcp_connections c
        where c.user_id = ${userId}
          and exists (select 1 from mcp_tokens t where t.connection_id = c.id and t.spent_at is null and t.expires_at > ${new Date(now())})
        order by c.created_at desc, c.id`;
      return rows.map((r: Record<string, unknown>) => ({
        id: String(r.id), clientId: String(r.client_id), clientName: String(r.client_name),
        createdAt: new Date(r.created_at as string).getTime(), lastUsedAt: new Date(r.last_used_at as string).getTime(),
      }));
    },

    async revokeMcpConnection(userId, connectionId) {
      if (!UUID.test(connectionId)) return false;
      const rows = await sql`delete from mcp_connections where id = ${connectionId} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async revokeMcpConnections(userId) {
      await sql`delete from mcp_connections where user_id = ${userId}`;
      // A code not yet exchanged would open a new connection a moment after "everywhere".
      await sql`delete from mcp_codes where user_id = ${userId}`;
    },

    async revokeMcpToken(tokenHash, clientId) {
      await sql`delete from mcp_connections
                where client_id = ${clientId} and id = (select connection_id from mcp_tokens where token_hash = ${tokenHash})`;
    },

    async pruneMcp() {
      const at = new Date(now());
      await sql`delete from mcp_codes where expires_at <= ${at}`;
      await sql`delete from mcp_tokens where expires_at <= ${at}`;
      const rows = await sql`
        delete from mcp_connections c
        where not exists (select 1 from mcp_tokens t where t.connection_id = c.id) returning c.id`;
      return rows.length;
    },

    async deleteMealForUndo(userId, mealId, undo) {
      if (!UUID.test(mealId)) return false;
      return await inTx(async (tx) => {
        const held = await tx`select 1 from meals where id = ${mealId} and user_id = ${userId} for update`;
        if (held.length === 0) return false;
        // A correction's copy cannot be used once the meal is gone; this deletion's copy is what stands.
        await tx`delete from mcp_undo where meal_id = ${mealId} and user_id = ${userId}`;
        await tx`
          insert into mcp_undo (id, connection_id, user_id, meal_id, before, after_version, expires_at)
          select ${undo.id}, ${undo.connectionId}, m.user_id, m.id, to_jsonb(m), null, ${new Date(undo.expiresAt)}
          from meals m where m.id = ${mealId} and m.user_id = ${userId}`;
        await tx`
          insert into mcp_undo_photos (undo_id, user_id, position, mime, bytes)
          select ${undo.id}, user_id, position, mime, bytes from meal_photos where meal_id = ${mealId} and user_id = ${userId}`;
        await tx`delete from meals where id = ${mealId} and user_id = ${userId}`;
        return true;
      });
    },

    async mealUndo(userId, connectionId, undoId) {
      if (!UUID.test(undoId)) return null;
      const [r] = await sql`
        select before, after_version, expires_at from mcp_undo
        where id = ${undoId} and user_id = ${userId} and connection_id = ${connectionId} and expires_at > ${new Date(now())}`;
      if (!r) return null;
      return {
        before: toMeal(json<MealRow>(r.before, {} as MealRow), await restrictionsOf(userId)),
        expiresAt: new Date(r.expires_at as string).getTime(),
        afterVersion: r.after_version === null ? null : num(r.after_version),
      };
    },

    async restoreDeletedMeal(userId, connectionId, undoId, verdicts) {
      if (!UUID.test(undoId)) return null;
      const restored = await inTx(async (tx) => {
        const [u] = await tx`
          select id, meal_id from mcp_undo
          where id = ${undoId} and user_id = ${userId} and connection_id = ${connectionId}
            and after_version is null and expires_at > ${new Date(now())} for update`;
        if (!u) return null;
        // ponytail: a deploy that adds a NOT NULL column to meals inside the day makes this insert
        // fail for the copies taken before it; the undo then answers "failed" and the copy expires.
        const back = await tx`
          insert into meals
          select (jsonb_populate_record(null::meals, before || jsonb_build_object(
            'version', (before->>'version')::int + 1, 'verdicts', ${verdicts}::jsonb))).*
          from mcp_undo where id = ${undoId} on conflict (id) do nothing returning id`;
        if (back.length === 0) return null;
        await tx`
          insert into meal_photos (id, meal_id, user_id, position, mime, bytes)
          select gen_random_uuid(), ${u.meal_id}, user_id, position, mime, bytes from mcp_undo_photos where undo_id = ${undoId}`;
        await tx`delete from mcp_undo where id = ${undoId}`;
        const [row] = await tx`select * from meals where id = ${u.meal_id} and user_id = ${userId}`;
        return row as MealRow;
      });
      return restored === null ? null : toMeal(restored, await restrictionsOf(userId));
    },

    async pruneMealUndo() {
      return (await sql`delete from mcp_undo where expires_at <= ${new Date(now())} returning id`).length;
    },

    async putEmailCode(email, codeHash, expiresAt, limits) {
      // ONE STATEMENT, because the two caps and the supersede share the same read: `prior` counts
      // the trailing hour's sends once, `ins` exists only while both limits admit the send, and
      // `sup` burns the address's earlier live codes only when the new row landed. The CTEs share
      // the statement's snapshot, so `sup` cannot see `ins`'s own row — which is exactly the row
      // it must not mark.
      //
      // The wait the caller gets is computed on the DATABASE's clock, not this process's: the two
      // can differ, and a resend refused by the server's minute would otherwise tell the client a
      // second it cannot keep.
      const rows = await sql`
        with prior as (
          select count(*)::int as n, min(created_at) as first_sent, max(created_at) as last_sent
            from email_codes
           where email = ${email} and created_at > now() - interval '1 hour'
        ), today as (
          select count(*)::int as n, min(created_at) as first_sent
            from email_codes
           where email = ${email} and created_at > now() - interval '1 day'
        ), ins as (
          insert into email_codes (id, email, code_hash, expires_at)
          select ${crypto.randomUUID()}, ${email}, ${codeHash}, ${new Date(expiresAt)}
           where (${limits.perHour} <= 0 or (select n from prior) < ${limits.perHour})
             and (${limits.perDay} <= 0 or (select n from today) < ${limits.perDay})
             and ((select last_sent from prior) is null
                  or (select last_sent from prior) <= now() - make_interval(secs => ${limits.resendSec}))
          returning email
        ), sup as (
          update email_codes set used_at = now()
           where email = ${email} and used_at is null and exists (select 1 from ins)
        ), sweep as (
          delete from email_codes where created_at < now() - interval '1 day'
        )
        select exists(select 1 from ins) as ok,
               greatest(
                 case when ${limits.perHour} > 0 and (select n from prior) >= ${limits.perHour}
                      then ceil(extract(epoch from ((select first_sent from prior) + interval '1 hour' - now())))
                      else 0 end,
                 case when ${limits.perDay} > 0 and (select n from today) >= ${limits.perDay}
                      then ceil(extract(epoch from ((select first_sent from today) + interval '1 day' - now())))
                      else 0 end,
                 ceil(extract(epoch from ((select last_sent from prior) + make_interval(secs => ${limits.resendSec}) - now())))
               )::int as wait_s`;
      if (rows[0].ok) return null;
      return Math.max(1, Number(rows[0].wait_s));
    },

    async spendEmailCode(email, codeHash, maxAttempts) {
      // The row and the compare are two steps BY DESIGN: the hash must be read out and compared
      // constant-time (`auth/timingsafe.ts`), never trusted into a WHERE clause — `code_hash = $x`
      // would be Postgres's early-exit compare, which is the timing side channel timingsafe.ts
      // exists to close.
      //
      // THE ATTEMPT IS CLAIMED BEFORE THE COMPARE, in one guarded update. Reading the row and
      // counting the miss afterwards let N parallel guesses all read it live and all be compared
      // before the fifth increment burnt it — the cap held for a serial attacker only. Here a
      // guess is compared only if it won one of the `maxAttempts` slots: a racing update waits on
      // the row lock and re-checks `attempts < max` against the row the winner left.
      const claimed = await sql`
        update email_codes set attempts = attempts + 1
         where id = (select id from email_codes
                      where email = ${email} and used_at is null and expires_at > now()
                      order by created_at desc limit 1)
           and used_at is null and attempts < ${maxAttempts}
        returning id, code_hash, attempts`;
      if (claimed.length === 0) return "dead";
      const row = claimed[0];
      if (!timingSafeEqual(String(row.code_hash), codeHash)) {
        // The max-th miss burns it; `used_at is null` keeps a concurrent successful spend from
        // being overwritten by a guess that arrived after it.
        if (Number(row.attempts) >= maxAttempts) {
          await sql`update email_codes set used_at = now() where id = ${row.id} and used_at is null`;
        }
        return "wrong";
      }
      // `used_at is null` is the single-use guarantee: a second verify racing the first waits on
      // the row lock, sees the mark, and answers "dead" — the code was already spent.
      const consumed = await sql`update email_codes set used_at = now()
        where id = ${row.id} and used_at is null returning id`;
      return consumed.length > 0 ? "ok" : "dead";
    },

    async unsendEmailCode(email, codeHash) {
      // One statement: the row goes, and the rows its own `sup` burnt come back. `putEmailCode`
      // stamps both with its statement's now(), so a superseded row's used_at IS the deleted row's
      // created_at; a code verified or burnt since carries a later instant and stays spent.
      await sql`
        with gone as (
          delete from email_codes
           where email = ${email} and code_hash = ${codeHash} and used_at is null
          returning created_at
        )
        update email_codes set used_at = null
         where email = ${email} and used_at in (select created_at from gone) and expires_at > now()`;
    },

    async restoreEmailCode(email, codeHash) {
      await sql`
        update email_codes set used_at = null, attempts = greatest(attempts - 1, 0)
         where id = (select id from email_codes
                      where email = ${email} and code_hash = ${codeHash}
                        and used_at is not null and expires_at > now()
                      order by used_at desc limit 1)`;
    },

    async putPushToken(userId, token, platform, app = "eait") {
      // The token is the key, so a device that signs into another account MOVES rather than
      // duplicating. `updated_at` is what a future sweep of dead installations would read.
      await sql`
        insert into push_tokens (token, user_id, platform, app, created_at, updated_at)
        values (${token}, ${userId}, ${platform}, ${app}, ${new Date(now())}, ${new Date(now())})
        on conflict (token) do update
          set user_id = excluded.user_id, platform = excluded.platform, app = excluded.app, updated_at = excluded.updated_at`;
    },

    async dropPushToken(userId, token) {
      const rows = await sql`
        delete from push_tokens where token = ${token} and user_id = ${userId} returning token`;
      return rows.length > 0;
    },

    async pushTokensFor(userId) {
      const rows = await sql`
        select token, platform, app from push_tokens where user_id = ${userId} order by created_at`;
      return (rows as Record<string, unknown>[]).map((r) => ({
        token: r.token as string,
        platform: r.platform as PushPlatform,
        app: parseApp(r.app as string),
      }));
    },

    async pushAudience() {
      const rows = await sql`
        select u.id, u.timezone, u.created_at, u.onboarded_at,
          (select min(t.created_at) from push_tokens t where t.user_id = u.id) as device_at
        from users u
        where u.push_off_at is null and exists (select 1 from push_tokens t where t.user_id = u.id)`;
      return (rows as Record<string, unknown>[]).map((r) => ({
        userId: r.id as string, timezone: (r.timezone as string | null) ?? null,
        createdAt: new Date(r.created_at as string | Date).toISOString(),
        onboardedAt: r.onboarded_at ? new Date(r.onboarded_at as string | Date).toISOString() : null,
        // The `exists` above is what makes `min` non-null.
        deviceAt: new Date(r.device_at as string | Date).toISOString(),
      }));
    },

    async timezoneOf(userId) {
      const rows = await sql`select timezone from users where id = ${userId}`;
      return ((rows[0] as Record<string, unknown> | undefined)?.timezone as string | null | undefined) ?? null;
    },

    async setChannel(userId, channel) {
      await sql`
        update users set channel = ${channel}, channel_first = coalesce(channel_first, ${channel})
        where id = ${userId} and channel is distinct from ${channel}`;
    },

    async setTimezone(userId, timezone, by = "app") {
      await sql`
        update users set timezone = ${timezone}, timezone_by = ${by}
        where id = ${userId} and (${by} = 'app' or timezone_by is distinct from 'app')`;
    },

    async claimPushSlot(userId, localDate, kind, ref, defaultMax = null) {
      // ONE transaction, so the account-row lock below is held to the insert: this account's claims
      // run one at a time and the count cannot interleave with another sender's insert. A missing
      // account throws, which is louder than a false and right for a sender that must not go on.
      return inTx(async (tx) => {
        const u = await tx`select push_daily_max from users where id = ${userId} for update`;
        if (u.length === 0) throw new Error("push_claim: no such user");
        const verdict = await claimVerdict(userId, localDate, kind, ref, defaultMax);
        if (verdict !== null) return { claimed: false as const, reason: verdict };
        const sender = pushSenderOf(kind, ref);
        // The primary key is the second guard (two replicas, same sender): a loss is sender-taken, never a throw.
        const won = await tx`insert into push_claim (user_id, local_date, sender, kind, ref)
          values (${userId}, ${localDate}, ${sender}, ${kind}, ${ref})
          on conflict do nothing returning sender`;
        if (won.length === 0) return { claimed: false as const, reason: "sender-taken" as const };
        // ROLLING DEPLOYS: the previous build claims the scheduled message on push_slot. Writing it
        // there keeps an old replica silent on a day this one took. Drop with `claimVerdict`'s read.
        if (sender === "scheduled") {
          await tx`insert into push_slot (user_id, local_date, kind, ref) values (${userId}, ${localDate}, ${kind}, ${ref})
            on conflict (user_id, local_date) do nothing`;
        }
        return { claimed: true as const };
      });
    },

    async pushSlotFree(userId, localDate, kind, ref, defaultMax = null) {
      return (await claimVerdict(userId, localDate, kind, ref, defaultMax)) === null;
    },

    async getPushDailyMax(userId) {
      const rows = await sql`select push_daily_max from users where id = ${userId}`;
      const v = rows[0]?.push_daily_max;
      return v === null || v === undefined ? null : num(v);
    },

    async setPushDailyMax(userId, n) {
      const rows = await sql`update users set push_daily_max = ${n} where id = ${userId} returning id`;
      return rows.length > 0;
    },

    async createSend(userId, r) {
      // `created_at` from the store's clock rather than the column default — the same reason
      // `users.created_at` takes one: a test that can move time forward cannot move `default now()`,
      // and the admin's push stats are filtered on this column.
      await sql`insert into send_log (id, user_id, kind, ref, template_key, lang, variant, token, state, created_at, title, body)
        values (${r.id}, ${userId}, ${r.kind}, ${r.ref}, ${r.templateKey}, ${r.lang}, ${r.variant}, ${r.token}, ${r.state}, ${new Date(now())}, ${r.title ?? null}, ${r.body ?? null})`;
    },

    async settleSend(userId, id, patch) {
      await sql`update send_log set
          state = ${patch.state},
          ticket_id = case when ${patch.ticketId !== undefined} then ${patch.ticketId ?? null} else ticket_id end,
          receipt_error = case when ${patch.receiptError !== undefined} then ${patch.receiptError ?? null} else receipt_error end,
          receipt_at = case when ${patch.receipt === true} then now() else receipt_at end
        where id = ${id} and user_id = ${userId}`;
    },

    async sendsAwaitingReceipt(limit) {
      const rows = await sql`select * from send_log
        where state = 'accepted' and receipt_at is null and ticket_id is not null
        order by created_at limit ${limit}`;
      return (rows as Record<string, unknown>[]).map(sendRow);
    },

    async expireStuckSends(before) {
      const rows = await sql`update send_log set state = 'expired', receipt_error = 'interrupted', receipt_at = now()
        where state = 'queued' and created_at < ${new Date(before)} returning id`;
      return (rows as unknown[]).length;
    },

    async recordPushOpen(userId, sendId, action) {
      const rows = await sql`
        insert into push_open (user_id, send_id, action)
        select user_id, id, ${action} from send_log where id = ${sendId} and user_id = ${userId}
        on conflict do nothing returning send_id`;
      return (rows as unknown[]).length > 0;
    },

    async recordPushDelivered(userId, sendId) {
      const rows = await sql`
        update send_log set delivered_at = now()
        where id = ${sendId} and user_id = ${userId} and delivered_at is null returning id`;
      return (rows as unknown[]).length > 0;
    },

    async pushOpenStats(range, timezone) {
      const { from: lo, to: hi } = range;
      // `at` is the send's instant to the millisecond, which is all the JS side can name: a meal
      // stamped at exactly the send's own `createdAt` must land inside [at, at + 24 h) however many
      // microseconds Postgres kept. `reached` leaves out what no phone ever got (dead, refused,
      // dry), so a stray open or the meal that followed is not a conversion.
      const rows = await sql`
        with s as (
          select *, date_trunc('milliseconds', created_at) as at,
                 state not in ('dead', 'refused', 'dry') as reached
          from send_log
          where (${lo === null} or created_at >= ${lo}) and (${hi === null} or created_at <= ${hi})
            and state <> 'would_have_sent' and ref is distinct from 'admin-test'
        )
        select (s.created_at at time zone ${timezone})::date::text as day, s.kind, s.template_key,
               count(*)::int as sent,
               count(*) filter (where s.state in ('accepted', 'delivered-to-apns', 'expired'))::int as accepted,
               count(*) filter (where s.state = 'dead')::int as dead,
               count(*) filter (where s.delivered_at is not null)::int as delivered,
               count(*) filter (where s.reached and o.send_id is not null)::int as opened,
               count(*) filter (where s.reached and exists (
                 select 1 from meals m
                 where m.user_id = s.user_id and m.ts >= s.at and m.ts < s.at + interval '24 hours'
               ))::int as converted
        from s left join push_open o on o.user_id = s.user_id and o.send_id = s.id
        group by 1, 2, 3
        order by 1 desc, 3`;
      return (rows as Record<string, unknown>[]).map((r) => ({
        day: r.day as string, kind: r.kind as PushStatRow["kind"], templateKey: r.template_key as string,
        sent: r.sent as number, accepted: r.accepted as number, dead: r.dead as number,
        delivered: r.delivered as number, opened: r.opened as number, converted: r.converted as number,
      }));
    },

    async listCampaigns() {
      const rows = await sql`select * from campaigns order by created_at desc, id`;
      return (rows as Record<string, unknown>[]).map(campaignRow);
    },

    async getCampaign(id) {
      const rows = await sql`select * from campaigns where id = ${id}`;
      return rows[0] ? campaignRow(rows[0] as Record<string, unknown>) : null;
    },

    async createCampaign(r) {
      await sql`insert into campaigns (id, name, template_key, segment, status, local_send_time, rollout_pct, promotional, variants, holdout_pct, created_by)
        values (${r.id}, ${r.name}, ${r.templateKey}, ${r.segment}::jsonb, ${r.status},
                ${r.localSendTime}, ${r.rolloutPct}, ${r.promotional}, ${r.variants}, ${r.holdoutPct}, ${r.createdBy})`;
    },

    async updateCampaign(id, p, from) {
      // `case when` keeps one statement for any subset of fields, as `settleSend` does.
      const rows = await sql`update campaigns set
          name = case when ${p.name !== undefined} then ${p.name ?? null} else name end,
          template_key = case when ${p.templateKey !== undefined} then ${p.templateKey ?? null} else template_key end,
          segment = case when ${p.segment !== undefined} then ${p.segment ?? {}}::jsonb else segment end,
          status = case when ${p.status !== undefined} then ${p.status ?? null} else status end,
          local_send_time = case when ${p.localSendTime !== undefined} then ${p.localSendTime ?? null} else local_send_time end,
          rollout_pct = case when ${p.rolloutPct !== undefined} then ${p.rolloutPct ?? null} else rollout_pct end,
          promotional = case when ${p.promotional !== undefined} then ${p.promotional ?? null} else promotional end,
          variants = case when ${p.variants !== undefined} then ${p.variants ?? null} else variants end,
          holdout_pct = case when ${p.holdoutPct !== undefined} then ${p.holdoutPct ?? null} else holdout_pct end,
          updated_at = now()
        where id = ${id} and (${from ?? null}::text is null or status = ${from ?? null}) returning *`;
      return rows[0] ? campaignRow(rows[0] as Record<string, unknown>) : null;
    },

    async markCampaignRunning(id) {
      const rows = await sql`update campaigns set status = 'running', updated_at = now()
        where id = ${id} and status = 'scheduled' returning id`;
      return (rows as unknown[]).length > 0;
    },

    async campaignsKilled() {
      const rows = await sql`select value from push_flags where name = 'campaigns_killed'`;
      return (rows[0] as Record<string, unknown> | undefined)?.value === true;
    },

    async setCampaignsKilled(killed) {
      await sql`insert into push_flags (name, value) values ('campaigns_killed', ${killed})
        on conflict (name) do update set value = excluded.value`;
    },

    async hasCampaignSend(userId, campaignId) {
      const rows = await sql`select 1 from campaign_send where user_id = ${userId} and campaign_id = ${campaignId}`;
      return (rows as unknown[]).length > 0;
    },

    async claimCampaignSend(userId, campaignId) {
      const rows = await sql`insert into campaign_send (user_id, campaign_id) values (${userId}, ${campaignId})
        on conflict do nothing returning campaign_id`;
      return (rows as unknown[]).length > 0;
    },

    async campaignReport(campaignId, range) {
      const { from: lo, to: hi } = range;
      const totals = await sql`
        select
          count(*) filter (where s.variant is distinct from 'test' and s.state not in ('dry','would_have_sent'))::int as sent,
          count(*) filter (where s.variant is distinct from 'test' and s.state in ('accepted','delivered-to-apns','expired'))::int as accepted,
          count(*) filter (where s.variant is distinct from 'test' and s.state = 'dead')::int as dead,
          count(*) filter (where s.variant is distinct from 'test' and s.state = 'dry')::int as dry,
          count(*) filter (where s.variant is distinct from 'test' and s.state not in ('dead','refused','dry','would_have_sent') and o.send_id is not null)::int as opened,
          count(*) filter (where s.variant = 'test')::int as test,
          count(*) filter (where s.variant is distinct from 'test' and s.state = 'would_have_sent')::int as held
        from send_log s left join push_open o on o.user_id = s.user_id and o.send_id = s.id
        where s.kind = 'campaign' and s.ref = ${campaignId}
          and (${lo === null} or s.created_at >= ${lo}) and (${hi === null} or s.created_at <= ${hi})`;
      // By ACCOUNT, because the comparison is of people, and INTENT TO TREAT for conversion: a meal after
      // the send counts whatever became of the delivery (the holdout has no dead rows, so filtering
      // them out would lower only the treated rate). Opened keeps its delivery filter; a held-out
      // account has nothing to open.
      const groups = await sql`
        with s as (
          select user_id, id, state, created_at,
                 case when state = 'would_have_sent' then 'holdout' else coalesce(variant, 'default') end as grp
          from send_log
          where kind = 'campaign' and ref = ${campaignId} and variant is distinct from 'test' and state <> 'dry'
            and (${lo === null} or created_at >= ${lo}) and (${hi === null} or created_at <= ${hi})
        )
        select grp,
               count(distinct user_id)::int as users,
               count(distinct user_id) filter (where grp <> 'holdout' and state not in ('dead','refused') and exists (
                 select 1 from push_open o where o.user_id = s.user_id and o.send_id = s.id))::int as opened,
               count(distinct user_id) filter (where exists (
                 select 1 from meals m
                 where m.user_id = s.user_id and m.ts >= date_trunc('milliseconds', s.created_at)
                   and m.ts < date_trunc('milliseconds', s.created_at) + interval '24 hours'))::int as converted
        from s group by grp order by grp`;
      const t = totals[0] as Record<string, number>;
      return {
        sent: t.sent!, accepted: t.accepted!, dead: t.dead!, dry: t.dry!, opened: t.opened!, test: t.test!, held: t.held!,
        groups: (groups as Record<string, unknown>[]).map((g) => ({
          group: g.grp as string, users: g.users as number, opened: g.opened as number, converted: g.converted as number,
        })),
      };
    },

    async sendLogFor(userId, limit) {
      const rows = await sql`select * from send_log where user_id = ${userId}
        order by created_at desc, id limit ${limit}`;
      return (rows as Record<string, unknown>[]).map(sendRow);
    },

    async recentSends(limit) {
      const rows = await sql`select * from send_log where state not in ('dry','would_have_sent')
        order by created_at desc, id limit ${limit}`;
      return (rows as Record<string, unknown>[]).map(sendRow);
    },

    async appendChat(userId, lines, opts) {
      if (lines.length === 0) return;
      // One transaction, and the account's row locked for its length: a bubble and its card land
      // together or not at all, and — because bigserial hands out numbers outside any transaction —
      // the lock is what keeps a concurrent turn of the same account from taking a seq between them.
      // A resend's failed source line goes in THIS write: if the new words roll back, it stays.
      await inTx(async (tx) => {
        await tx`select id from users where id = ${userId} for update`;
        for (const line of lines) await insertChatLine(tx, userId, line, null);
        if (opts?.replaceFailedLineId !== undefined) await deleteChatLineInTx(tx, userId, opts.replaceFailedLineId, true);
      });
    },

    async chatBefore(userId, before, limit) {
      const rows = before === null
        ? await sql`
            select c.*, h.state as held_state, h.captured_at as held_captured_at,
                   h.focus_meal_id as held_focus_meal_id, h.focus_note as held_focus_note,
                   q.id as quote_id, q.role as quote_role, q.text as quote_text
              from chat_messages c
            left join held_messages h on h.user_id = c.user_id and h.line_seq = c.seq
            left join chat_messages q on q.id = c.reply_to and q.user_id = c.user_id
            where c.user_id = ${userId} order by c.seq desc limit ${limit}`
        : await sql`
            select c.*, h.state as held_state, h.captured_at as held_captured_at,
                   h.focus_meal_id as held_focus_meal_id, h.focus_note as held_focus_note,
                   q.id as quote_id, q.role as quote_role, q.text as quote_text
              from chat_messages c
            left join held_messages h on h.user_id = c.user_id and h.line_seq = c.seq
            left join chat_messages q on q.id = c.reply_to and q.user_id = c.user_id
            where c.user_id = ${userId} and c.seq < ${before} order by c.seq desc limit ${limit}`;
      return (rows as Record<string, unknown>[]).map(toChat);
    },

    async countUserChat(userId) {
      const rows = await sql`select count(*)::int as n from chat_messages where user_id = ${userId}`;
      return num(rows[0].n);
    },

    async getLine(userId, lineId) {
      if (!UUID.test(lineId)) return null;
      const rows = await sql`select * from chat_messages where id = ${lineId} and user_id = ${userId}`;
      return rows.length > 0 ? toChat(rows[0] as Record<string, unknown>) : null;
    },
    async photoLineFor(userId, mealId) {
      if (!UUID.test(mealId)) return null;
      const rows = await sql`select * from chat_messages where user_id = ${userId} and kind = 'photo' and meal_id = ${mealId} order by seq desc limit 1`;
      return rows.length > 0 ? toChat(rows[0] as Record<string, unknown>) : null;
    },
    async carrierLineFor(userId, mealId) {
      if (!UUID.test(mealId)) return null;
      const rows = await sql`select * from chat_messages
        where user_id = ${userId} and role = 'user'
          and ((kind = 'photo' and meal_id = ${mealId}) or (kind = 'text' and pending_id = ${mealId}))
        order by seq desc limit 1`;
      return rows.length > 0 ? toChat(rows[0] as Record<string, unknown>) : null;
    },
    async deleteLine(userId, lineId) {
      if (!UUID.test(lineId)) return false;
      return await inTx(async (tx) => await deleteChatLineInTx(tx, userId, lineId));
    },
    async holdMessage(userId, input) {
      return await inTx(async (tx) => {
        // The account row serializes holds and chat writes of this account, exactly as appendChat
        // already relies on: the user line, the reservations and the row are one write.
        await tx`select id from users where id = ${userId} for update`;
        const existing = await tx`select * from held_messages where user_id = ${userId} and client_id = ${input.clientId}`;
        if (existing.length > 0) return toHeld(existing[0] as Record<string, unknown>);
        const count = await tx`select count(*)::int as n from held_messages
          where user_id = ${userId} and state in ('held','released')`;
        if (num(count[0].n) >= input.maxActive) return "cap" as const;
        const lineSeq = await insertChatLine(tx, userId, {
          role: "user", kind: "text", text: input.text, clientId: input.clientId, replyTo: input.replyTo ?? null,
        }, null);
        const answerSeqs: number[] = [];
        for (let i = 0; i < HELD_ANSWER_SEQ_RESERVE; i++) {
          const r = await tx`select nextval('chat_messages_seq_seq')::bigint as seq`;
          answerSeqs.push(num(r[0].seq));
        }
        const literal = `{${answerSeqs.join(",")}}`;
        const rows = await tx`
          insert into held_messages (user_id, client_id, text, focus_meal_id, focus_note, captured_at, timezone, line_seq, answer_seqs, state, created_at)
          values (${userId}, ${input.clientId}, ${input.text}, ${input.focusMealId ?? null}, ${input.focusMealNote === true},
                  ${input.capturedAt === null || input.capturedAt === undefined ? null : new Date(input.capturedAt)},
                  ${input.timezone ?? null}, ${lineSeq}, ${literal}::bigint[], 'held', ${new Date(now())})
          returning *`;
        if (input.replacesLineId !== undefined) await deleteChatLineInTx(tx, userId, input.replacesLineId, true);
        return toHeld(rows[0] as Record<string, unknown>);
      });
    },

    async getHeldMessage(userId, clientId) {
      const rows = await sql`select * from held_messages where user_id = ${userId} and client_id = ${clientId}`;
      return rows.length > 0 ? toHeld(rows[0] as Record<string, unknown>) : null;
    },

    async activeHeldMessages(userId) {
      const rows = await sql`select * from held_messages
        where user_id = ${userId} and state in ('held','released') order by line_seq`;
      return (rows as Record<string, unknown>[]).map(toHeld);
    },

    async accessibleHeldAccounts(at) {
      const rows = await sql`
        select distinct h.user_id from held_messages h join users u on u.id = h.user_id
        where h.state in ('held','released') and (
          u.entitlement_lifetime_product_id is not null
          or (u.entitlement_expires_at is not null and u.entitlement_expires_at > ${new Date(at)})
          or coalesce(
              case
                when u.referral_banked_days > 0 and u.entitlement_expires_at is not null
                  then greatest(coalesce(u.bonus_until, '-infinity'::timestamptz), u.entitlement_expires_at)
                         + (u.referral_banked_days * interval '1 day')
                else u.bonus_until
              end,
              '-infinity'::timestamptz
            ) > ${new Date(at)}
        )
        order by h.user_id`;
      return (rows as Record<string, unknown>[]).map((r) => String(r.user_id));
    },

    async releaseNextHeldMessage(userId) {
      return await inTx(async (tx) => {
        await tx`select id from users where id = ${userId} for update`;
        const running = await tx`select 1 from held_messages where user_id = ${userId} and state = 'released' limit 1`;
        if (running.length > 0) return "busy" as const;
        if (!HELD_MESSAGE_TRANSITIONS.held.includes("released")) return null;
        const rows = await tx`
          update held_messages set state = 'released', released_at = ${new Date(now())}
          where (user_id, client_id) = (
            select user_id, client_id from held_messages
            where user_id = ${userId} and state = 'held'
            order by line_seq limit 1
          ) and state = 'held'
          returning *`;
        return rows.length > 0 ? toHeld(rows[0] as Record<string, unknown>) : null;
      });
    },

    async settleHeldMessage(userId, clientId, state) {
      if (!HELD_MESSAGE_TRANSITIONS.released.includes(state)) return false;
      const rows = await sql`
        update held_messages set state = ${state}, settled_at = ${new Date(now())}, text = ''
        where user_id = ${userId} and client_id = ${clientId} and state = 'released'
        returning client_id`;
      return rows.length > 0;
    },

    async removeHeldMessage(userId, clientId) {
      if (!HELD_MESSAGE_TRANSITIONS.held.includes("removed") || !HELD_MESSAGE_TRANSITIONS.released.includes("removed")) return false;
      const rows = await sql`
        update held_messages set state = 'removed', settled_at = ${new Date(now())}, text = ''
        where user_id = ${userId} and client_id = ${clientId} and state in ('held', 'released')
        returning client_id`;
      return rows.length > 0;
    },

    async writeHeldAnswer(userId, clientId, patch: HeldLinePatch, lines) {
      return await inTx(async (tx) => {
        await tx`select id from users where id = ${userId} for update`;
        const rows = await tx`select * from held_messages where user_id = ${userId} and client_id = ${clientId}`;
        if (rows.length === 0) return false;
        const held = toHeld(rows[0] as Record<string, unknown>);
        if (held.state !== "released") return false;
        if (lines.length > held.answerSeqs.length) throw new Error("held answer has more lines than its reserved positions");
        const patched = await tx`
          update chat_messages set pending_id = ${patch.pendingId}, meal_id = ${patch.mealId},
                 intent = ${patch.intent}, analysis_id = ${patch.analysisId === null ? null : Number(patch.analysisId)}
          where user_id = ${userId} and seq = ${held.lineSeq} and client_id = ${clientId}
          returning seq`;
        if (patched.length === 0) return false;
        for (const [i, line] of lines.entries()) await insertChatLine(tx, userId, line, held.answerSeqs[i]!);
        if (!HELD_MESSAGE_TRANSITIONS.released.includes("answered")) throw new Error("released → answered is not a held-message transition");
        const settled = await tx`
          update held_messages set state = 'answered', settled_at = ${new Date(now())}, text = ''
          where user_id = ${userId} and client_id = ${clientId} and state = 'released'
          returning client_id`;
        if (settled.length === 0) throw new Error("held answer wrote without its row still released");
        return true;
      });
    },

    async deleteMealLines(userId, mealId) {
      if (!UUID.test(mealId)) return 0;
      const rows = await sql`delete from chat_messages where user_id = ${userId} and kind <> 'photo' and meal_id = ${mealId} returning id`;
      return rows.length;
    },
    async deleteMealComments(userId, mealId) {
      if (!UUID.test(mealId)) return 0;
      // Rows from before #1752 carry no meal id: they belong to the card they directly follow.
      const rows = await sql`
        delete from chat_messages c where c.user_id = ${userId} and c.role = 'assistant' and c.kind = 'text'
          and (c.meal_id = ${mealId} or (c.meal_id is null and exists (
            select 1 from chat_messages card where card.user_id = c.user_id and card.kind = 'meal' and card.meal_id = ${mealId}
              and card.seq < c.seq and not exists (
                select 1 from chat_messages x where x.user_id = c.user_id and x.seq > card.seq and x.seq < c.seq
                  and not (x.role = 'assistant' and x.kind = 'text' and x.meal_id is null)))))
        returning c.id`;
      return rows.length;
    },
    async updateLineText(userId, lineId, text) {
      if (!UUID.test(lineId)) return false;
      const rows = await sql`update chat_messages set text = ${text} where id = ${lineId} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async countUserPhotos(userId, date) {
      const rows = await sql`
        select count(*)::int as n from analyses
        where user_id = ${userId} and date = ${date} and scope = 'photo'`;
      return num(rows[0].n);
    },

    async countUserAnalyses(userId) {
      // Served by the prefix of analyses_user_date_idx (user_id, date, scope).
      const rows = await sql`select count(*)::int as n from analyses where user_id = ${userId}`;
      return num(rows[0].n);
    },

    async getFreeAnalyses(userId) {
      const rows = await sql`select free_analyses from users where id = ${userId}`;
      const v = rows[0]?.free_analyses;
      return v === null || v === undefined ? null : num(v);
    },

    async setFreeAnalyses(userId, n) {
      const rows = await sql`update users set free_analyses = ${n} where id = ${userId} returning id`;
      return rows.length > 0;
    },

    async recordAnalysis(userId, date, scope) {
      const rows = await sql`
        insert into analyses (user_id, date, scope) values (${userId}, ${date}, ${scope}) returning id`;
      return String(rows[0].id);
    },

    async recordLlmCall(userId, call) {
      const rows = await sql`
        insert into llm_calls (
          user_id, analysis_id, kind, model_requested, model_served, provider,
          prompt_tokens, completion_tokens, reasoning_tokens, cost_usd,
          ms_first_byte, ms_first_item, ms_total, status, attempt, fallback_used,
          generation_id, images, image_bytes, error_body
        ) values (
          ${userId}, ${call.analysisId}, ${call.kind}, ${call.modelRequested}, ${call.modelServed}, ${call.provider},
          ${call.promptTokens}, ${call.completionTokens}, ${call.reasoningTokens}, ${call.costUsd},
          ${call.msFirstByte}, ${call.msFirstItem}, ${call.msTotal}, ${call.status}, ${call.attempt}, ${call.fallbackUsed},
          ${call.generationId}, ${call.images}, ${call.imageBytes}, ${call.errorBody}
        ) returning id`;
      return rows.length > 0;
    },

    async llmCalls(userId) {
      const rows = await sql`
        select id, analysis_id, kind, model_requested, model_served, provider,
               prompt_tokens, completion_tokens, reasoning_tokens, cost_usd,
               ms_first_byte, ms_first_item, ms_total, status, attempt, fallback_used,
               generation_id, images, image_bytes, error_body, created_at
          from llm_calls where user_id = ${userId} order by id`;
      return (rows as Record<string, unknown>[]).map((r) => ({
        id: String(r.id),
        analysisId: r.analysis_id === null ? null : String(r.analysis_id),
        kind: String(r.kind),
        modelRequested: String(r.model_requested),
        modelServed: r.model_served === null ? null : String(r.model_served),
        provider: r.provider === null ? null : String(r.provider),
        promptTokens: r.prompt_tokens === null ? null : num(r.prompt_tokens),
        completionTokens: r.completion_tokens === null ? null : num(r.completion_tokens),
        reasoningTokens: r.reasoning_tokens === null ? null : num(r.reasoning_tokens),
        costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
        msFirstByte: r.ms_first_byte === null ? null : num(r.ms_first_byte),
        msFirstItem: r.ms_first_item === null ? null : num(r.ms_first_item),
        msTotal: num(r.ms_total),
        status: String(r.status),
        attempt: num(r.attempt),
        fallbackUsed: r.fallback_used === true,
        generationId: r.generation_id === null ? null : String(r.generation_id),
        images: num(r.images),
        imageBytes: num(r.image_bytes),
        errorBody: r.error_body === null ? null : String(r.error_body),
        createdAt: (r.created_at as Date).getTime(),
      }));
    },

    async addCost(userId, analysisId, usd) {
      const rows = usd === null
        ? await sql`update analyses set unpriced_calls = unpriced_calls + 1
                     where id = ${analysisId} and user_id = ${userId} returning id`
        : await sql`update analyses set cost_usd = coalesce(cost_usd, 0) + ${usd}::float8
                     where id = ${analysisId} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async recordTiming(userId, analysisId, timing) {
      const rows = await sql`update analyses
                set ms_queue = ${timing.queue}, ms_first_item = ${timing.firstItem}, ms_total = ${timing.total},
                    ms_ground = ${timing.ground ?? null}
               where id = ${analysisId} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async analysisCosts(userId, analysisIds) {
      // Built by hand for the reason `getMeals` gives. Only digits reach it: the ids came out of this
      // store, and anything else is dropped rather than cast.
      const ids = analysisIds.filter((id) => /^\d+$/.test(id));
      if (ids.length === 0) return [];
      const literal = `{${ids.join(",")}}`;
      const rows = await sql`
        select id, cost_usd, unpriced_calls from analyses
        where user_id = ${userId} and id = any(${literal}::bigint[])`;
      return (rows as Record<string, unknown>[]).map((r) => ({
        id: String(r.id),
        costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
        unpricedCalls: num(r.unpriced_calls),
      }));
    },

    async undoAnalysis(userId, analysisId) {
      const rows = await sql`
        delete from analyses where id = ${analysisId} and user_id = ${userId} returning id`;
      return rows.length > 0;
    },

    async recordRecognition(userId, rec) {
      // Scoped like `recordLlmCall` — and the analysis must be THEIRS: the foreign key proves an
      // id exists, not whose it is, so the exists clause is what answers that. One row per
      // analysis: a retried job re-reads under the charge it kept, and its second answer
      // replaces the first — the newest resolved read is the one the meal was made from.
      const rows = await sql`
        insert into recognitions (user_id, analysis_id, model, prompt_key, prompt_version, raw, items, kcal)
        select ${userId}, ${rec.analysisId}, ${rec.model}, ${rec.promptKey}, ${rec.promptVersion},
               ${rec.raw}, ${rec.items}, ${rec.kcal}
         where exists (select 1 from analyses where id = ${rec.analysisId} and user_id = ${userId})
        on conflict (analysis_id) do update set
          model = excluded.model, prompt_key = excluded.prompt_key, prompt_version = excluded.prompt_version,
          raw = excluded.raw, items = excluded.items, kcal = excluded.kcal, created_at = now()
        returning id`;
      return rows.length > 0;
    },

    async attachRecognitionMeal(userId, analysisId, mealId) {
      // Both ids scoped to the account: holding somebody's analysis id links nothing.
      const rows = await sql`
        update recognitions set meal_id = ${mealId}
         where user_id = ${userId} and analysis_id = ${analysisId}
           and exists (select 1 from meals where id = ${mealId} and user_id = ${userId})
        returning id`;
      return rows.length > 0;
    },

    async adminRecognitions(filter) {
      // THE ADMIN'S REVIEW LIST (ieat-app#3422): unscoped like every admin read, and carrying no
      // `raw` — the text stays on the detail read, which is the one place it is looked at.
      const rows = await sql`
        select r.id, r.user_id, r.analysis_id, r.meal_id, r.model, r.prompt_key, r.prompt_version,
               r.kcal, r.created_at,
               m.date as meal_date, m.kcal as meal_kcal, m.corrected as meal_corrected,
               m.photos as meal_photos
          from recognitions r left join meals m on m.id = r.meal_id
         where (${filter.from ?? null}::timestamptz is null or r.created_at >= ${filter.from ?? null})
           and (${filter.to ?? null}::timestamptz is null or r.created_at <= ${filter.to ?? null})
           -- A free-text match: the admin types a piece of the served id ("qwen"), never the whole.
           and (${filter.model ?? null}::text is null or position(${filter.model ?? null} in r.model) > 0)
           -- The meal's photo_compression (ieat-app#3421): no meal means no coefficient, and a
           -- null compared to a bound is null — the refused reads simply never match.
           and (${filter.compressionMin ?? null}::float8 is null or m.photo_compression >= ${filter.compressionMin ?? null})
           and (${filter.compressionMax ?? null}::float8 is null or m.photo_compression <= ${filter.compressionMax ?? null})
         order by r.created_at desc, r.id desc
         limit ${Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 200)))}`;
      return (rows as Record<string, unknown>[]).map(toRecognition);
    },

    async adminRecognition(id) {
      const rows = await sql`
        select r.id, r.user_id, r.analysis_id, r.meal_id, r.model, r.prompt_key, r.prompt_version,
               r.kcal, r.created_at, r.raw, r.items,
               m.date as meal_date, m.kcal as meal_kcal, m.corrected as meal_corrected,
               m.items as meal_items, m.photos as meal_photos
          from recognitions r left join meals m on m.id = r.meal_id
         where r.id = ${id}`;
      const r = rows[0] as Record<string, unknown> | undefined;
      if (!r) return null;
      return { ...toRecognition(r), raw: (r.raw ?? null) as string | null, items: json<MealItem[]>(r.items, []),
        meal: recognitionMeal(r, true) as AdminRecognition["meal"] };
    },

    async claimTurn(userId, clientId) {
      const rows = await sql`
        insert into turns (user_id, client_id, claimed_at) values (${userId}, ${clientId}, ${new Date(now())})
        on conflict (user_id, client_id) do nothing returning client_id`;
      return rows.length > 0;
    },

    async getTurn(userId, clientId) {
      const rows = await sql`
        select outcome, claimed_at from turns where user_id = ${userId} and client_id = ${clientId}`;
      const r = rows[0] as { outcome: unknown; claimed_at: Date } | undefined;
      if (!r) return null;
      return { outcome: json<object | null>(r.outcome, null), claimedAt: new Date(r.claimed_at).getTime() };
    },

    async settleTurn(userId, clientId, outcome) {
      await sql`
        update turns set outcome = ${outcome}
        where user_id = ${userId} and client_id = ${clientId}`;
    },

    async enqueueJob(userId, input) {
      const queue = await jobQueue(input.kind, input.requestVersion);
      return await inTx(async (tx) => {
        const claimed = await tx`
          insert into turns (user_id, client_id, claimed_at) values (${userId}, ${input.clientId}, ${new Date(now())})
          on conflict (user_id, client_id) do nothing returning client_id`;
        if (claimed.length === 0) return false;
        // Through our transaction: a rolled-back turn leaves no job behind, and a job never runs
        // ahead of its photos.
        await boss.send(queue, {
          userId, clientId: input.clientId, kind: input.kind, requestVersion: input.requestVersion,
          request: input.request, step: input.step, items: [], updatedAt: new Date(now()).toISOString(),
        }, {
          db: { executeSql: async (text, values) => ({ rows: (await tx.unsafe(text, values as unknown[])) as unknown[] }) },
          ...(input.group !== undefined ? { group: { id: input.group } } : {}),
        });
        for (const [i, p] of input.photos.entries()) {
          await tx`
            insert into meal_photos (id, meal_id, user_id, client_id, position, mime, bytes)
            values (${crypto.randomUUID()}, ${null}, ${userId}, ${input.clientId}, ${i}, ${p.mime}, ${Buffer.from(p.bytes)})`;
        }
        await tx`select pg_notify('eait_jobs', '')`;
        return true;
      });
    },

    async getJob(userId, clientId) {
      const rows = await sql`
        select j.*, t.outcome from job_rows j left join turns t using (user_id, client_id)
        where j.user_id = ${userId} and j.client_id = ${clientId}`;
      return rows[0] ? toJob(rows[0] as JobRow) : null;
    },

    async listJobs(userId, opts) {
      const bar = opts.cursor ? opts.cursor.indexOf("|") : -1;
      const [cu, cc] = bar > 0 ? [opts.cursor!.slice(0, bar), opts.cursor!.slice(bar + 1)] : [null, null];
      const rows = await sql`
        select j.*, t.outcome from job_rows j left join turns t using (user_id, client_id)
        where j.user_id = ${userId}
          and (${opts.state} = 'all' or (${opts.state} = 'active') = (j.state <> 'settled'))
          and (${opts.since === null ? null : new Date(opts.since)}::timestamptz is null or j.updated_at > ${opts.since === null ? null : new Date(opts.since)}::timestamptz)
          and (${cu}::timestamptz is null or (j.updated_at, j.client_id) < (${cu}::timestamptz, ${cc}))
        order by j.updated_at desc, j.client_id desc limit ${opts.limit + 1}`;
      const page = rows.slice(0, opts.limit).map((r: unknown) => toJob(r as JobRow));
      const last = page[page.length - 1];
      return { jobs: page, cursor: rows.length > opts.limit && last ? `${new Date(last.updatedAt).toISOString()}|${last.clientId}` : null };
    },

    async jobPhotos(userId, clientId) {
      const rows = await sql`
        select mime, bytes from meal_photos
        where user_id = ${userId} and client_id = ${clientId} and meal_id is null order by position`;
      return rows.map((r: { mime: string; bytes: Uint8Array }) => ({ mime: r.mime, bytes: new Uint8Array(r.bytes) }));
    },

    // THE FENCE, in every write a running attempt makes: `state = 'active'` and our `owner` in its
    // data. Once pg-boss has retried the job (heartbeat lapsed) or another replica claimed it, the
    // write matches nothing and the attempt ends without writing more.
    async jobProgress(userId, clientId, owner, step, items) {
      const rows = await sql`
        update pgboss.job set data = data || jsonb_build_object('step', ${step}::int, 'items', ${items}::jsonb, 'updatedAt', now())
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId} and state = 'active' and data->>'owner' = ${owner}
        returning id`;
      if (rows.length > 0) await sql`select pg_notify('eait_job', ${`${userId}:${clientId}`})`;
      return rows.length > 0;
    },

    async followJob(userId, clientId, until) {
      await sql`
        update pgboss.job set data = data || jsonb_build_object('followedUntil', ${new Date(until)}::timestamptz)
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId}`;
    },

    async removeJob(userId, clientId) {
      const rows = await sql`
        update pgboss.job set data = data || jsonb_build_object('removedAt', now(), 'updatedAt', now())
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId} and state in ('created', 'retry', 'active')
        returning id`;
      if (rows.length > 0) await sql`select pg_notify('eait_job', ${`${userId}:${clientId}`})`;
      return rows.length > 0;
    },

    async settleJob(userId, clientId, owner, outcome) {
      return await inTx(async (tx) => {
        const rows = await tx`
          update pgboss.job set state = 'completed', completed_on = now(), output = ${outcome}::jsonb,
                 data = data || jsonb_build_object('updatedAt', now())
          where data->>'userId' = ${userId} and data->>'clientId' = ${clientId} and state = 'active' and data->>'owner' = ${owner}
          returning id`;
        if (rows.length === 0) return false;
        await tx`update turns set outcome = ${outcome} where user_id = ${userId} and client_id = ${clientId}`;
        await tx`delete from meal_photos where user_id = ${userId} and client_id = ${clientId} and meal_id is null`;
        await tx`select pg_notify('eait_job', ${`${userId}:${clientId}`})`;
        return true;
      });
    },

    async claimPush(userId, clientId) {
      const rows = await sql`
        update pgboss.job set data = data || jsonb_build_object('pushedAt', now())
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId}
          and not data ? 'pushedAt' and not data ? 'removedAt'
          and (not data ? 'followedUntil' or (data->>'followedUntil')::timestamptz < now())
        returning id`;
      return rows.length > 0;
    },

    async chargeAnalysis(userId, date, scope, opts = {}) {
      // ONE transaction for the fence, the lock, the count and the insert (#2679). The job row is
      // taken BEFORE the account row, and that order is load-bearing: `mergeUsers` locks the
      // anonymous account's `pgboss.job` rows `for update` and then its users row `for update`, so
      // job-before-users is that path's order and this hot one must match — the charge would
      // otherwise be one half of a lock cycle against it.
      return await inTx(async (tx) => {
        let stamped: string | null = null;
        if (opts.job) {
          // The per-account lock `mergeUsers` takes first: see there.
          await lockAccounts(tx, [userId]);
          const j = await tx`
            select data->>'analysisId' as analysis_id from pgboss.job
            where data->>'userId' = ${userId} and data->>'clientId' = ${opts.job.clientId}
              and state = 'active' and data->>'owner' = ${opts.job.owner} and not data ? 'removedAt'
            for update`;
          // Lost BEFORE anything is written: a dead attempt orphans no charge, and a removed job owes none.
          if (j.length === 0) return "lost" as const;
          stamped = j[0].analysis_id as string | null;
          if (stamped !== null) {
            // The dead attempt's charge, still on the ledger: the retry runs on it rather than
            // charging a second time. A row given back (`undoAnalysis`) falls through to a fresh one.
            const live = await tx`select 1 from analyses where id = ${stamped}::bigint and user_id = ${userId}`;
            if (live.length > 0) return { analysisId: stamped, fresh: false };
          }
        }
        const acct = await tx`select free_analyses from users where id = ${userId} for update`;
        // The account row's lock is the cap serializer, `claimPushSlot`'s own trick: this
        // account's charges serialize, and a count racing another charge's insert cannot happen.
        if (acct.length === 0) {
          // A job can outlive its account — no foreign key reaches pgboss.job — and then `lost`
          // is what the empty users row above answers, not the job's own row being gone.
          if (opts.job) return "lost" as const;
          throw new Error("chargeAnalysis: no such user");
        }
        if (opts.limit) {
          const own = acct[0].free_analyses;
          const max = opts.limit.over === "day" ? opts.limit.max
            : Math.max(own === null || own === undefined ? 0 : num(own), opts.limit.floor);
          const rows = opts.limit.over === "day"
            ? await tx`select count(*)::int as n from analyses where user_id = ${userId} and date = ${date} and scope = ${scope}`
            : await tx`select count(*)::int as n from analyses where user_id = ${userId}`;
          if (num(rows[0].n) >= max) return "cap" as const;
        }
        const ins = await tx`
          insert into analyses (user_id, date, scope) values (${userId}, ${date}, ${scope}) returning id`;
        const analysisId = String(ins[0].id);
        if (opts.job) {
          // Same statement shape the read fenced with: the row is locked to this transaction, so
          // the stamp cannot lose the lease the read already won.
          await tx`update pgboss.job set data = data || jsonb_build_object('analysisId', ${analysisId}::text)
            where data->>'userId' = ${userId} and data->>'clientId' = ${opts.job.clientId}
              and state = 'active' and data->>'owner' = ${opts.job.owner}`;
        }
        return { analysisId, fresh: true };
      });
    },

    async landJobMeal(userId, clientId, owner, meal) {
      const held = await sql`
        update pgboss.job set data = data || jsonb_build_object('mealId', ${meal.id}::text, 'updatedAt', now())
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId} and state = 'active' and data->>'owner' = ${owner}
          and not data ? 'mealId'
        returning id`;
      if (held.length === 0) return false;
      await methods.insertMeal(meal);
      await sql`
        update meal_photos set meal_id = ${meal.id}
        where user_id = ${userId} and client_id = ${clientId} and meal_id is null`;
      await sql`
        update meals set photos = (select count(*) from meal_photos where meal_id = ${meal.id})
        where id = ${meal.id} and user_id = ${userId}`;
      return true;
    },

    // A meal the router resolved, not one this job inserted — `landJobMeal`'s fenced stamp alone
    // (#1347). Overwriting is allowed: a re-route mid-run still means the last meal it wrote to.
    async bindJobMeal(userId, clientId, owner, mealId) {
      const rows = await sql`
        update pgboss.job set data = data || jsonb_build_object('mealId', ${mealId}::text, 'updatedAt', now())
        where data->>'userId' = ${userId} and data->>'clientId' = ${clientId} and state = 'active' and data->>'owner' = ${owner}
        returning id`;
      if (rows.length > 0) await sql`select pg_notify('eait_job', ${`${userId}:${clientId}`})`;
      return rows.length > 0;
    },

    // Back to `retry`, not `created`: pg-boss counts the next claim as a second attempt, as the
    // lease version did, so a non-retryable kind still refuses to run twice.
    async releaseJobs(owner) {
      const rows = await sql`
        update pgboss.job set state = 'retry', start_after = now(), data = (data - 'owner') || jsonb_build_object('updatedAt', now())
        where state = 'active' and data->>'owner' = ${owner} returning id`;
      if (rows.length > 0) await sql`select pg_notify('eait_jobs', '')`;
      return rows.length;
    },

    // pg-boss claims (`fetch`: SKIP LOCKED, active, retry_count) and its monitor fails or retries a
    // job whose heartbeat lapsed, up to the queue's `retryLimit` of 1 — two attempts, as before.
    // The owner and the per-job heartbeat window are ours, stamped right after the claim.
    async claimJob(owner, registry, leaseMs) {
     return await inTx(async (tx) => {
      // The claim and its heartbeat commit together: a process that died between them left a job no
      // heartbeat could fail, live for pg-boss's own fifteen minutes (calodex_app#4899).
      const db = fromBunSql(tx as unknown as Parameters<typeof fromBunSql>[0]);
      for (const { kind, version, grouped } of registry) {
        for (let v = 1; v <= version; v++) {
          // `groupConcurrency: 1` is pg-boss's own answer to one-job-per-group (#1347): a created
          // job whose group a running job already holds is filtered out of the fetch, so the next
          // eligible job claims instead and the waiting one runs when the first settles.
          const [job] = await boss.fetch(await jobQueue(kind, v), { batchSize: 1, db, ...(grouped ? { groupConcurrency: 1 } : {}) });
          if (!job) continue;
          await sql`
            update pgboss.job set heartbeat_on = now(), heartbeat_seconds = ${heartbeatSeconds(leaseMs)},
                   data = data || jsonb_build_object('owner', ${owner}::text, 'updatedAt', now())
            where id = ${job.id}::uuid`;
          const rows = await sql`select j.*, null as outcome from job_rows j where j.boss_id = ${job.id}::uuid`;
          return rows[0] ? toJob(rows[0] as JobRow) : null;
        }
      }
      return null;
     });
    },

    async heartbeatJobs(owner, leaseMs) {
      const rows = await sql`
        update pgboss.job set heartbeat_on = now(), heartbeat_seconds = ${heartbeatSeconds(leaseMs)}
        where state = 'active' and data->>'owner' = ${owner} returning id`;
      return rows.length;
    },

    // Queued too long, or failed by pg-boss after its last attempt: the turn gets `outcome`.
    // ponytail: 500 per call, so a large backlog drains over several ticks instead of one long
    // transaction that stalls the worker; set-based turns/photos updates if that ever lags.
    async expireJobs(createdBefore, outcome) {
      return await inTx(async (tx) => {
        const rows = await tx`
          with picked as (
            select id from pgboss.job
             where data ? 'userId' and not data ? 'expiredAt'
               and ((state in ('created', 'retry') and created_on < ${new Date(createdBefore)}) or state = 'failed')
             limit 500 for update skip locked)
          update pgboss.job j set state = case when j.state = 'failed' then j.state else 'cancelled' end,
                 completed_on = coalesce(j.completed_on, now()),
                 data = j.data || jsonb_build_object('expiredAt', now(), 'updatedAt', now())
            from picked where j.id = picked.id
          returning j.data->>'userId' as user_id, j.data->>'clientId' as client_id`;
        for (const r of rows as { user_id: string; client_id: string }[]) {
          await tx`update turns set outcome = ${outcome} where user_id = ${r.user_id} and client_id = ${r.client_id}`;
          await tx`delete from meal_photos where user_id = ${r.user_id} and client_id = ${r.client_id} and meal_id is null`;
          await tx`select pg_notify('eait_job', ${`${r.user_id}:${r.client_id}`})`;
        }
        return (rows as { user_id: string; client_id: string }[]).map((r) => ({ userId: r.user_id, clientId: r.client_id }));
      });
    },

    async forgetJobs(before) {
      const gone = await sql`
        delete from pgboss.job
        where data ? 'userId' and state in ('completed', 'cancelled', 'failed')
          and coalesce((data->>'updatedAt')::timestamptz, created_on) < ${new Date(before)}
        returning id`;
      await sql`delete from meal_photos where meal_id is null and created_at < ${new Date(before)}`;
      return gone.length;
    },

    async forgetTurnOutcomes(before) {
      const rows = await sql`
        update turns set outcome = null where outcome is not null and claimed_at < ${new Date(before)} returning client_id`;
      return rows.length;
    },

    async putHealthDays(userId, days, workoutDays) {
      if (days.length === 0 && workoutDays === undefined) return 0;
      // One transaction: a partially applied batch would leave a day updated and the next one not,
      // and the phone would report a successful sync over a window it did not actually store. The
      // workout list is inside the same transaction because the count is derived from it.
      return await inTx(async (tx) => {
        for (const day of days) {
          await tx.unsafe(HEALTH_UPSERT, [
            userId,
            day.date,
            ...HEALTH_FIELDS.map((f) => day[f.key] ?? null),
          ]);
        }

        if (workoutDays !== undefined) {
          const affected = new Set<string>();
          for (const list of workoutDays) {
            const items = [...list.items];
            const ids = items.map((w) => w.id);
            // Replacement, never union: a workout missing from an authoritative day was deleted in
            // Health. The same id elsewhere moves rather than duplicating, so its old day is an
            // affected day too and its count is recomputed below.
            await tx`
              delete from health_workouts
              where user_id = ${userId} and date = ${list.date}
                and not (id = any(${uuidArray(ids)}::uuid[]))`;
            const previous = ids.length === 0 ? [] : await tx`
              select id, date from health_workouts
              where user_id = ${userId} and id = any(${uuidArray(ids)}::uuid[])`;
            for (const row of previous) {
              const date = String(row.date);
              if (date !== list.date) affected.add(date);
            }
            if (items.length > 0) {
              const params: unknown[] = [userId, list.date];
              const values = items.map((w, i) => {
                const at = 3 + i * 6;
                params.push(w.id, w.kind, w.start, w.end, w.kcal, w.activeEnergy);
                return `($1,$2,$${at},$${at + 1},$${at + 2},$${at + 3},$${at + 4},$${at + 5})`;
              }).join(",");
              await tx.unsafe(`
                insert into health_workouts (user_id, date, id, kind, start_at, end_at, kcal, active_energy)
                values ${values}
                on conflict (user_id, id) do update set
                  date = excluded.date, kind = excluded.kind,
                  start_at = excluded.start_at, end_at = excluded.end_at,
                  kcal = excluded.kcal, active_energy = excluded.active_energy`, params);
            }
            affected.add(list.date);
          }

          for (const date of affected) {
            const rows = await tx`
              select
                (select count(*) from health_workouts where user_id = ${userId} and date = ${date})::int as n,
                exists(select 1 from health_days where user_id = ${userId} and date = ${date}) as has_day`;
            const count = Number(rows[0]?.n ?? 0);
            const hasDay = rows[0]?.has_day === true;
            // An authoritative empty list over no row creates nothing: the row's mere existence is
            // what clients read as "Health data arrived". Every other case carries exactly the list length.
            if (!hasDay && count === 0) continue;
            await tx.unsafe(`
              insert into health_days (user_id, date, workouts, workouts_synced, updated_at)
              values ($1, $2, $3, true, now())
              on conflict (user_id, date) do update set
                workouts = $3, workouts_synced = true, updated_at = now()`, [userId, date, count]);
          }
        }
        return days.length;
      });
    },

    async healthDaysSince(userId, since) {
      const rows = await sql`
        select * from health_days where user_id = ${userId} and date >= ${since}
        order by date desc`;
      return rows.map((r: Record<string, unknown>) => toHealthDay(r));
    },

    async healthWorkoutsForDate(userId, date) {
      const rows = await sql`
        select * from health_workouts where user_id = ${userId} and date = ${date}
        order by start_at desc`;
      return rows.map((r: Record<string, unknown>) => toHealthWorkout(r));
    },

    async healthWorkoutsSince(userId, since) {
      const rows = await sql`
        select * from health_workouts where user_id = ${userId} and date >= ${since}
        order by start_at desc`;
      return rows.map((r: Record<string, unknown>) => toHealthWorkout(r));
    },

    async pruneHealthDaysBefore(before) {
      // Across every account, deliberately — see the port. `returning date` rather than a count
      // query first: one statement, and nothing between a read and the delete it decided.
      // ponytail: seq scan, the primary key is (user_id, date) and there is no index on date
      // alone. It runs once a day over a table bounded by five years per account, and adding an
      // index to speed up a daily delete would cost every upsert on the sync path.
      await sql`delete from health_workouts where date < ${before}`;
      const rows = await sql`delete from health_days where date < ${before} returning date`;
      return rows.length;
    },

    async deleteUser(userId) {
      // `on delete cascade` clears tokens, push tokens, meals, pendings, analyses, portion
      // corrections, the chat thread AND onboarding events with the row. The last one is deliberate — see the note on `deleteUser` in the port.
      // The gate first: a referral delivery gated on this account serializes against the cascade
      // instead of inserting a grant row into a vanishing parent.
      await inTx(async (tx) => {
        await lockAccountForDelete(tx, userId);
        await tx`delete from users where id = ${userId}`;
      });
    },

    async pruneAbandonedAccounts(before) {
      // Across every account, like the sweeps it sits beside — see the port for the rule. `device`
      // is the one provider that does NOT disqualify: it is the anonymous credential an install is
      // born with, the very class being swept, rather than a way back. `telegram` does disqualify
      // although `signsIn` answers false for it — somebody is listening on that transport.
      //
      // `onboarding_events` is the last veto (#3357): one funnel row and the whole account — profile,
      // events and the device that could still reach it — is kept forever. What remains deletable is
      // the pure shell: a credential that never produced an event.
      //
      // The `not exists` clauses are IN the delete, the same guarded-statement rule as
      // `pruneHealthDaysBefore`: nothing interleaves between qualifying and going. ONE statement
      // for the whole sweep used to mean its `set null` cascade took friends' rows in scan order
      // with no gate a delivery shares — the deadlock #1396 reproduced. Now: candidate ids first,
      // then ONE transaction per account running the delete prelude before the guarded delete.
      // The condition is one string shared by the candidate read and the delete — written twice
      // is how a rule drifts.
      const at = new Date(before);
      const qualify = `u.created_at < $1
          and u.entitlement_event_at is null
          and not exists (
            select 1 from identities i
            where i.user_id = u.id and i.provider <> 'device')
          and not exists (select 1 from meals m where m.user_id = u.id)
          and not exists (
            select 1 from tokens t
            where t.user_id = u.id and t.last_used_at >= $1)
          and not exists (
            select 1 from onboarding_events e
            where e.user_id = u.id)`;
      // The candidate read is ONE short transaction, each account's its own — `rawTx`, because
      // SCOPE marks this method "raw": there is no outer transaction, so nothing holds a
      // connection while a per-account one waits for the next slot of the pool.
      const candidates = await rawTx((tx) => tx.unsafe(
        `select u.id::text as id from users u where ${qualify} order by u.id`, [at]));
      let deleted = 0;
      let failed = 0;
      let firstError: Error | undefined;
      for (const { id } of candidates as { id: string }[]) {
        // EACH ACCOUNT ITS OWN TRANSACTION, and its own failure: candidates are read in id
        // order, so letting one error end the pass would keep every later account from ever
        // being swept. Carry on; the caller hears about them all at once below — COUNTS, never
        // the ids: index.ts logs this message, and a down database would print every candidate
        // id to the log (#1406, #1407).
        try {
          await rawTx(async (tx) => {
            await lockAccountForDelete(tx, id);
            const rows = await tx.unsafe(
              `delete from users u where u.id = $2::uuid and ${qualify} returning u.id`, [at, id]);
            deleted += rows.length;
          });
        } catch (error) {
          failed++;
          firstError ??= error instanceof Error ? error : new Error(String(error));
        }
      }
      if (failed > 0) {
        throw new Error(
          `pruneAbandonedAccounts: ${failed} of ${candidates.length} accounts failed; `
          + `swept ${deleted}. First error: ${firstError!.message}`);
      }
      return deleted;
    },

    async tryLeadership() {
      // A dead session takes its advisory locks with it, so whatever this process held is gone
      // already — not-leader is the honest answer, and the next call re-contests on a fresh
      // connection. Said rather than returned raw, because "no connection" reading as "still
      // leader" is the failure a second Telegram poller is made of.
      const deadSession = async (e: unknown): Promise<boolean> => {
        console.error(`[eait] leadership connection lost: ${(e as Error)?.message ?? e}`);
        leaderHeld = false;
        const dead = elector;
        elector = null;
        await dead?.end().catch(() => {});
        return false;
      };
      if (leaderHeld) {
        // Held: ask pg_locks rather than re-taking it. Session advisory locks STACK on repeat
        // acquisition, so a second `pg_try_advisory_lock` on this connection would be a count
        // nothing ever unlocks; this answers "does this session still hold it" instead.
        try {
          const [r] = await electorSql()`
            select count(*)::int as n from pg_locks
             where locktype = 'advisory' and pid = pg_backend_pid()
               and classid = ${ADVISORY_CLASS} and objid = ${LEADER_LOCK_KEY}`;
          leaderHeld = Number(r?.n ?? 0) > 0;
          return leaderHeld;
        } catch (e) {
          return deadSession(e);
        }
      }
      try {
        const [r] = await electorSql()`
          select pg_try_advisory_lock(${ADVISORY_CLASS}, ${LEADER_LOCK_KEY}) as ok`;
        leaderHeld = r?.ok === true;
        return leaderHeld;
      } catch (e) {
        return deadSession(e);
      }
    },

    async releaseLeadership() {
      leaderHeld = false;
      const e = elector;
      elector = null;
      // `end` closes the session and the lock goes with it — no unlock needed, which is also why
      // a crashed leader's lock does not have to be waited out.
      await e?.end().catch(() => {});
    },

    async onJobNotify(handlers) {
      const subs: SQL.ListenSubscription[] = [];
      const add = async (channel: string, fn: (payload: string) => void) => {
        let acknowledged = false;
        const s = await pool.listen(channel, fn, () => {
          if (acknowledged) console.warn(`[eait] job LISTEN ${channel}: connection dropped and re-subscribed; notifications missed meanwhile are covered by the poll`);
          acknowledged = true;
        });
        subs.push(s);
        listening.add(s);
      };
      try {
        await add("eait_job", (key) => {
          const i = key.indexOf(":");
          if (i > 0) handlers.job(key.slice(0, i), key.slice(i + 1));
        });
        await add("eait_jobs", () => handlers.enqueued());
      } catch (e) {
        for (const s of subs) { listening.delete(s); await s.unlisten().catch(() => {}); }
        throw e;
      }
      return async () => {
        for (const s of subs) { listening.delete(s); await s.unlisten().catch(() => {}); }
      };
    },

    async close() {
      for (const s of listening) await s.unlisten().catch(() => {});
      listening.clear();
      leaderHeld = false;
      const e = elector;
      elector = null;
      await e?.end().catch(() => {});
      await boss.stop({ graceful: false, close: false }).catch(() => {});
      await pool.end();
    },
  };

  /**
   * Every method, wrapped in a transaction that says whose rows it may touch.
   *
   * This is the half that makes the policies bite. Without it they would be applied and inert:
   * nothing would ever set `app.user_id`, every statement would run unscoped, and a forgotten
   * `user_id = ?` would read the whole table exactly as it did before.
   *
   * An UNCLASSIFIED method is a hard error at construction rather than a silent unscoped one,
   * because the failure it would otherwise cause is a method quietly reading everybody's rows.
   */
  const wrapped: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(methods) as [string, unknown][]) {
    if (typeof fn !== "function") { wrapped[name] = fn; continue; }
    const how = SCOPE[name];
    if (how === undefined) {
      throw new Error(
        `[eait] store method ${name} is not in SCOPE: say whose rows it may touch, in store.pg.ts`,
      );
    }
    if (how === "raw") { wrapped[name] = fn; continue; }
    const call = fn as (...args: unknown[]) => Promise<unknown>;
    wrapped[name] = async (...args: unknown[]) => {
      const userId = how === "unscoped" ? null
        : typeof how === "number" ? args[how]
        : how(args);
      // A user-scoped method with no user to declare. The policy will refuse every row, which is
      // the safe answer and reads as "nothing there" — so say loudly why, or it looks like data
      // that went missing.
      if (how !== "unscoped" && (typeof userId !== "string" || userId === "")) {
        console.error(
          `[eait] store.${name} ran with no user id declared (got ${typeof userId}); ` +
          `row-level security will refuse every row it asks for`,
        );
      }
      // The turn's cutoff, when this call is part of one (#276): a store call a dead turn left
      // running — a method body still unwinding inside a race the request already lost — is
      // refused rather than handed a pooled connection to hold.
      const deadline = storeDeadline.getStore();
      if (deadline?.signal.aborted) throw deadline.signal.reason;
      // ALREADY INSIDE A STORE CALL — one method reaching another. Joining that transaction is
      // right: a second one would take a second connection and its own snapshot, and a method that
      // holds one connection while waiting for another deadlocks the pool at saturation.
      //
      // But it DECLARES ITS OWN SCOPE inside it, and puts the caller's back afterwards. Simply
      // running on the caller's declaration would ignore this method's `SCOPE` entry entirely —
      // and the dangerous direction is quiet: a scoped caller reaching an "unscoped" method would
      // give it the caller's user, so the global sweep or cross-account read it was classified for
      // would match only that one account's rows and report success. That is the silent denial the
      // line below throws an error to prevent. No method calls another today; this is what keeps
      // the construction-time "every method is classified" check meaning what it says when one does.
      const joined = active.getStore();
      if (joined) {
        const before = await joined`
          select coalesce(current_setting('app.user_id', true), '') as u,
                 coalesce(current_setting('app.unscoped', true), '') as s`;
        const prevUser = String(before[0]?.u ?? "");
        const prevUnscoped = String(before[0]?.s ?? "");
        if (how === "unscoped") await joined`select set_config('app.unscoped', 'on', true)`;
        else {
          await joined`select set_config('app.user_id', ${typeof userId === "string" ? userId : ""}, true)`;
          // Explicitly, because the CALLER may have been unscoped: a scoped method must not inherit
          // the escape. A fresh transaction has neither set, which is why the path below needs one
          // statement and this one needs two.
          await joined`select set_config('app.unscoped', 'off', true)`;
        }
        try {
          return await call(...args);
        } finally {
          // Best effort, for the reason `unscoped()` gives: on the error path the transaction is
          // already aborted, and a throwing `finally` replaces the exception that actually happened.
          try {
            await joined`select set_config('app.user_id', ${prevUser}, true)`;
            await joined`select set_config('app.unscoped', ${prevUnscoped}, true)`;
          } catch { /* the transaction is going away; the original error is the one worth having */ }
        }
      }

      return await pool.begin(async (tx) => {
        // The caller may have given up while this queued for a connection: the reservation rolls
        // straight back rather than being spent on a result nobody is waiting for.
        if (deadline?.signal.aborted) throw deadline.signal.reason;
        // Postgres's own bound on every statement below, from the turn's remaining clock: a wedged
        // statement dies at the bound and the transaction rolls back — the release a pooled
        // connection held by a wedged query cannot get from a promise race (#276).
        if (deadline !== undefined)
          await tx`select set_config('statement_timeout', ${String(Math.max(1, deadline.at - Date.now()))}, true)`;
        if (how === "unscoped") await tx`select set_config('app.unscoped', 'on', true)`;
        else await tx`select set_config('app.user_id', ${typeof userId === "string" ? userId : ""}, true)`;
        return await active.run(tx, () => call(...args));
      });
    };
  }
  const store = wrapped as unknown as Store;

  // THE SHIPPED PROMPTS, BEFORE ANYTHING IS SERVED. This is the self-hosted deployment's copy of
  // what `memoryStore` does in its constructor: a clone of this repo boots holding the six prompts
  // as rows, so /admin has something to edit and an operator can read what the server sends. It
  // also carries a CHANGED constant onto a host that has booted before, without touching a row an
  // admin wrote — which is the only reason the `source` column exists.
  //
  // It cannot throw (see `syncShippedPrompts`), so a read-only database, a lost race with a second
  // instance, or a missing column on an older host all leave a server that still answers, from the
  // constants, exactly as it did before there was a table.
  await syncShippedPrompts(store);

  // The food index is a boot-time build (#615): `putFoodRefs` keeps it current from here on, and
  // `refreshFoodIndex` rebuilds it on a snapshot load and on the daily per-replica pass.
  await store.refreshFoodIndex();

  return store;
}

function campaignRow(r: Record<string, unknown>): CampaignRow {
  const seg = typeof r.segment === "string" ? JSON.parse(r.segment) : r.segment;
  return {
    id: r.id as string, name: r.name as string, templateKey: r.template_key as CampaignRow["templateKey"],
    segment: seg as CampaignRow["segment"], status: r.status as CampaignRow["status"],
    localSendTime: r.local_send_time as string, rolloutPct: r.rollout_pct as number,
    promotional: r.promotional as boolean, variants: r.variants as number, holdoutPct: r.holdout_pct as number, createdBy: (r.created_by as string | null) ?? null,
    createdAt: new Date(r.created_at as string).toISOString(), updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

function sendRow(r: Record<string, unknown>): SendLogRow {
  return {
    id: r.id as string, userId: r.user_id as string, kind: r.kind as SendKind, ref: (r.ref as string | null) ?? null,
    templateKey: r.template_key as string, lang: r.lang as string, variant: (r.variant as string | null) ?? null,
    token: r.token as string, state: r.state as SendLogState, ticketId: (r.ticket_id as string | null) ?? null,
    receiptError: (r.receipt_error as string | null) ?? null,
    createdAt: new Date(r.created_at as string).toISOString(),
    receiptAt: r.receipt_at ? new Date(r.receipt_at as string).toISOString() : null,
    deliveredAt: r.delivered_at ? new Date(r.delivered_at as string).toISOString() : null,
    title: (r.title as string | null) ?? null, body: (r.body as string | null) ?? null,
  };
}

