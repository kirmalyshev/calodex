// The thread: the conversation as the server kept it.
//
// Written by the engine functions that produce a turn — `handleText`, `logPhotoMeal`,
// `confirmPendingMeal`, `cancelPendingMeal`, `editMeal` — and by `appendLines` for what the app may
// add without a model turn: the user's own words and Calodex's scripted lines by id. Read by
// `chatHistory`. The Chat tab is this thread's continuation, so nothing the app shows in it is
// something the server does not have. A refused turn writes nothing: there was no turn.

import {
  type AppendLine, type AppendLinesResponse, type ChatEntry, type ChatHistoryResponse, type Lang, type MealRecord, type Profile,
  type DailyTotals, type FoodTargets, MAX_APPEND_LINES_PER_BATCH, MAX_USER_LINE, askLines, capVerdictLines, firstVerdictLines,
  isScriptedLineId, localDate, promptById, scriptedLine, scriptedParams, verdictInlineText, verdictLabels,
} from "@eait/shared";
import type { ChatAppend, ChatIntent, ChatMessage } from "../store.ts";
import { dayLedger, judged } from "./day-ledger.ts";
import type { EngineDeps } from "./deps.ts";
import { releaseHeldMessagesAfterAccess } from "./held-release.ts";
import { onboardingContentFor, type OnboardingSignals } from "./onboarding.ts";

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
/** Lines one account may hold. Append-only rows on a box that is dumped nightly; refused, never trimmed. */
const MAX_THREAD_LINES = 10_000;

/** What a thunk builds: the lines, and how to undo anything it claimed if they cannot be written. */
export interface Remembered {
  lines: ChatAppend[];
  undo?: () => Promise<void>;
  /** A meal whose earlier comments these lines replace; they go only once the new lines are certain to be written (#1752). */
  supersede?: string | undefined;
  /** A failed held line this turn's words replace; it is deleted only inside the same store write as these lines. */
  replaceFailedLineId?: string | undefined;
}

// The only claim an `undo` hands back is the once-per-account greeting: a release that fails
// spends it with nothing written, so it is the one failure here worth a line in the log.
const release = (e: unknown) => console.error(`[eait] claim release failed: ${(e as Error)?.message ?? e}`);

/**
 * Append lines in order. NEVER fails the turn that called it: the meal is written by then, and a
 * failed thread write must not make the client retry a meal it already has. Logged, so a store
 * that drops lines is visible in the one place anybody debugging this would look.
 */
export async function remember(
  deps: EngineDeps,
  userId: string,
  // A thunk when BUILDING the lines touches the store too (the first verdict takes a claim, a
  // correction reads the profile): that work must sit inside the same guard as the write.
  lines: ChatAppend[] | (() => Promise<ChatAppend[] | Remembered>),
): Promise<void> {
  let undo: (() => Promise<void>) | undefined;
  try {
    const built = typeof lines === "function" ? await lines() : lines;
    const r: Remembered = Array.isArray(built) ? { lines: built } : built;
    undo = r.undo;
    // Nothing to write is an exit like any other: whatever the thunk claimed goes back.
    if (r.lines.length === 0) { await undo?.().catch(release); return; }
    // The bound is a property of the thread, so it holds on every path that writes one — the
    // editor's PATCH sits behind no cap and no limiter, and would otherwise grow it without end.
    // ponytail: count-then-write, so two concurrent turns can overshoot by one batch. The bound is
    // against runaway growth, not a quota; a count under the account lock if exactness ever matters.
    if ((await deps.store.countUserChat(userId)) + r.lines.length > MAX_THREAD_LINES) {
      console.error(`[eait] thread full for one account; ${r.lines.length} line(s) not kept`);
      await undo?.().catch(release);
      return;
    }
    if (r.supersede) await deps.store.deleteMealComments(userId, r.supersede);
    await deps.store.appendChat(userId, r.lines,
      r.replaceFailedLineId === undefined ? undefined : { replaceFailedLineId: r.replaceFailedLineId });
  } catch (e) {
    console.error(`[eait] thread write failed: ${(e as Error)?.message ?? e}`);
    // The one thing a failed write must not keep: a claim on words that never landed.
    await undo?.().catch(release);
  }
}

/**
 * The day's numbers a cap line needs, or null when there is nothing true to say about today.
 *
 * Both guards belong to the lines built from this rather than to the caller: a meal on another
 * day has nothing to say about today, and an unreadable profile has no targets to say it against.
 */
async function dayStanding(
  deps: EngineDeps,
  userId: string,
  meal: MealRecord,
  totals: DailyTotals,
): Promise<{ targets: FoodTargets; eatenToday: { kcal: number; protein_g: number; satfat_g: number; sodium_mg: number }; lang: Lang } | null> {
  if (meal.date !== localDate(deps.config.timezone)) return null;
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  // The LANGUAGE comes out with the numbers, because the sentence built from them is composed here
  // rather than on the phone: this read is the only place either caller has a profile in hand.
  return {
    targets: (await dayLedger(deps, userId, profile, meal.date))(meal.date, totals).targets,
    eatenToday: { kcal: totals.kcal, protein_g: totals.protein_g, satfat_g: totals.satfat_g, sodium_mg: totals.sodium_mg },
    lang: profile.lang,
  };
}

/**
 * What a landed meal still says under its card: the coach's computed cap lines (#130), one per
 * declared cap verdict that is not on plan. No day's standing — #1066 retired the running
 * arithmetic; the card already carries the numbers.
 *
 * NOT ON THE ACCOUNT'S FIRST MEAL: the greeting is speaking there. The callers pass this only when
 * the greeting produced no lines, which is exactly "the greeting is spent" — one condition, read
 * where it is already known, rather than a second claim lookup here.
 */
export async function afterLog(
  deps: EngineDeps,
  userId: string,
  meal: MealRecord,
  totals: DailyTotals,
): Promise<ChatAppend[]> {
  const day = await dayStanding(deps, userId, meal, totals);
  if (!day) return [];
  return capVerdictLines({ meal, targets: day.targets, verdicts: meal.verdicts, eatenToday: day.eatenToday }, day.lang)
    .map((text) => ({ role: "assistant" as const, kind: "text" as const, text, speaker: "gabie" as const, mealId: meal.id }));
}

/**
 * What a CORRECTED meal says under its card (#1752): the one change line (#119) and the cap lines
 * recomputed from the corrected numbers. The card stays where it is — a correction writes none —
 * and every earlier comment about this meal goes, so nothing in the thread describes numbers the
 * meal no longer has.
 */
export async function afterCorrection(
  deps: EngineDeps,
  userId: string,
  meal: MealRecord,
  totals: DailyTotals,
  changeLine: string | null,
): Promise<Remembered> {
  const change: ChatAppend[] = changeLine
    ? [{ role: "assistant", kind: "text", text: changeLine, speaker: "gabie", mealId: meal.id }] : [];
  return { lines: [...change, ...await afterLog(deps, userId, meal, totals)], supersede: meal.id };
}

/**
 * Calodex's first verdict, as lines for the thread. Spoken on the account's FIRST
 * meal only; every later meal is the card. `totals` are the day's after the meal.
 */
export async function firstVerdict(
  deps: EngineDeps,
  userId: string,
  profile: Profile,
  meal: MealRecord,
  totals: DailyTotals,
  via: "photo" | "text",
  caption: string | null = null,
): Promise<Remembered> {
  // "for the rest of today" — a first meal typed as "pizza yesterday" gets the card and no speech,
  // and does NOT spend the greeting: the claim below is taken only for a meal that can be spoken about.
  if (meal.date !== localDate(deps.config.timezone)) return { lines: [] };
  // Built BEFORE the claim: `remember` can only hand a claim back once it holds `undo`, so a throw
  // between claiming and returning would spend the greeting on words nobody ever read.
  const { targets } = (await dayLedger(deps, userId, profile, meal.date))(meal.date, totals);
  const lines: ChatAppend[] = firstVerdictLines({
    goal: profile.goal ?? "maintain", targets, via, verdicts: meal.verdicts, caption,
    meal: { kcal: meal.kcal, satfat_g: meal.satfat_g, sodium_mg: meal.sodium_mg, confidence: meal.confidence },
    eatenToday: { kcal: totals.kcal, protein_g: totals.protein_g, satfat_g: totals.satfat_g, sodium_mg: totals.sodium_mg },
  }, profile.lang).map((text) => ({ role: "assistant", kind: "text", text, speaker: "gabie" as const, mealId: meal.id }));
  if (!(await deps.store.claimFirstVerdict(userId))) return { lines: [] };
  // Spent only when the greeting lands; a failed write hands it back for the next meal.
  return { lines, undo: () => deps.store.releaseFirstVerdict(userId) };
}

/**
 * What the APP may append: the user's own words, and Calodex's scripted lines by id. All-or-nothing,
 * and never assistant prose — the client names a line, the server owns the words.
 */
export async function appendLines(
  deps: EngineDeps, userId: string, lines: AppendLine[],
  client: Pick<OnboardingSignals, "orderVersion" | "verdictVersion"> = {},
): Promise<AppendLinesResponse> {
  const bad = { appended: 0, reason: "bad-line" } as const;
  if (lines.length > MAX_APPEND_LINES_PER_BATCH) return bad;
  if (lines.length > 0 && (await deps.store.countUserChat(userId)) + lines.length > MAX_THREAD_LINES) {
    return { appended: 0, reason: "thread-full" };
  }
  // Looked up ONCE, for both of the things that need it: the onboarding question's words, and the
  // LANGUAGE every scripted line is written in. A scripted line pays for a profile read now, which
  // it did not before #358 — the alternative is an English camera primer on an account that asked
  // for Italian, and one keyed read is the cheapest thing in this function.
  const said = lines.filter((l) => typeof l === "object" && l !== null && l.role === "assistant");
  const needsAsk = said.some((l) => "ask" in l);
  const profile = needsAsk || said.some((l) => "scripted" in l) ? await deps.store.getProfile(userId) : null;
  const lang: Lang = profile?.lang ?? "en";
  const asked = needsAsk ? await askResolver(deps, userId, profile, client) : null;

  const out: ChatAppend[] = [];
  for (const l of lines) {
    if (typeof l !== "object" || l === null) return bad;
    if (l.role === "user" && typeof l.text === "string" && l.text.trim() !== "" && l.text.length <= MAX_USER_LINE) {
      out.push({ role: "user", kind: "text", text: l.text });
    } else if (l.role === "assistant" && "scripted" in l && isScriptedLineId(l.scripted)) {
      // Parameters are the one place client text reaches an assistant line: declared keys only,
      // short, or the whole batch is refused.
      const params = scriptedParams(l.scripted, l.params ?? {});
      if (params === null) return bad;
      out.push({ role: "assistant", kind: "text", text: scriptedLine(l.scripted, lang, params) });
    } else if (l.role === "assistant" && "ask" in l && asked) {
      // A coordinate, not a sentence. The words come from THIS server's copy of the onboarding
      // content, so nothing the phone sends can reach the thread as prose.
      const text = asked(l.ask);
      if (text === null || text.trim() === "") return bad;
      out.push({ role: "assistant", kind: "text", text });
    } else {
      return bad;
    }
  }
  if (out.length > 0) await deps.store.appendChat(userId, out);
  return { appended: out.length };
}

/**
 * Resolve an onboarding question's coordinate into the sentence this server would ask.
 *
 * `askLines` is the SAME function the app renders from — shared, so the thread holds the question
 * as this server words it rather than as a phone claims it was worded. The two agree on every
 * revision both sides have; they can differ for the few hundred milliseconds before the fetched
 * content reaches the app, which renders its compiled-in copy first by design. Both sentences are
 * legitimate copy for the same question, and the alternative — trusting the phone's text — is the
 * thing this route exists to prevent.
 *
 * It reads the profile for the one substitution the shipped copy has (`{loseTail}`, the pace
 * warning that belongs only to somebody losing weight), which is why the profile is fetched here
 * rather than assumed — and why `switchGoal` drains the queue before it patches the goal.
 *
 * Returns null for anything out of range, and the caller refuses the whole batch: a line index past
 * the end of an ask is a client and a server that disagree about the copy, and guessing which
 * sentence was meant would put a question in the thread that nobody was asked.
 */
async function askResolver(
  deps: EngineDeps,
  userId: string,
  profile: Profile | null,
  client: Pick<OnboardingSignals, "orderVersion" | "verdictVersion">,
): Promise<(ref: { prompt: string; line: number }) => string | null> {
  // The PROFILE is the caller's, and the content is fetched in ITS language: the thread must hold
  // the question in the language the account is being asked in, not in the server's default.
  // The chat has no `tz`/`region` of its own to send — experiments that need them do not enroll
  // here, which is exactly what "unknown means not eligible" is for. The ORDER capability is the
  // phone's own (`?order=` on the lines route, ieat-app#2788): a build that cannot walk an ordered
  // arm it holds was shown the live copy, so that is the line the thread must quote.
  const content = await onboardingContentFor(deps, userId, {
    lang: profile?.lang ?? "en", surface: "app", orderVersion: client.orderVersion ?? 0, verdictVersion: client.verdictVersion ?? 0,
  });
  return (ref) => {
    if (!profile) return null;
    if (typeof ref !== "object" || ref === null) return null;
    if (!Number.isInteger(ref.line) || ref.line < 0) return null;
    const prompt = promptById(ref.prompt as never);
    if (!prompt) return null;
    return askLines(prompt, { content: content, lang: profile.lang }, profile)[ref.line] ?? null;
  };
}

/**
 * A page of the thread, oldest first, plus the cursor for the page before it.
 *
 * Meal cards are resolved on READ — one batched lookup per page — so the card shows the meal as it
 * is now and a verdict never outlives the numbers it described.
 */
export async function chatHistory(
  deps: EngineDeps,
  userId: string,
  opts: { before?: number | null; limit?: number },
): Promise<ChatHistoryResponse> {
  // Opening the thread is the net for an access grant its path missed (and for a replica that was
  // down when it landed). The scan is a no-op for an account that holds nothing.
  await releaseHeldMessagesAfterAccess(deps, userId);
  const { page, meals, lang, before } = await chatPage(deps, userId, opts);
  return { entries: page.map((m) => toEntry(m, meals, lang)), before };
}

/**
 * A line as the admin's thread reads it: the app's entry, plus how it was produced (#486), and — on
 * the line that opened a charged turn — the analysis that paid for it and what it cost (#525).
 * `cost` is null when the named analysis has no row any more.
 */
export type AdminChatEntry = ChatEntry & {
  intent: ChatIntent | null;
  model: string | null;
  analysisId: string | null;
  cost: { usd: number | null; unpricedCalls: number } | null;
};

/**
 * The same page with how each line was produced and what its turn cost — for the admin's thread and
 * nothing else (#486, #525). The entries are `toEntry`'s, so the panel still reads what the person
 * saw; the app is never sent these fields, because it has no use for any of them.
 */
export async function chatHistoryWithProvenance(
  deps: EngineDeps,
  userId: string,
  opts: { before?: number | null; limit?: number },
): Promise<{ entries: AdminChatEntry[]; before: number | null }> {
  const { page, meals, lang, before } = await chatPage(deps, userId, opts);
  const paid = page.flatMap((m) => (m.analysisId ? [m.analysisId] : []));
  const costs = new Map((paid.length > 0 ? await deps.store.analysisCosts(userId, paid) : []).map((c) => [c.id, c]));
  return {
    entries: page.map((m) => {
      const c = m.analysisId ? costs.get(m.analysisId) : undefined;
      return {
        ...toEntry(m, meals, lang), intent: m.intent, model: m.model, analysisId: m.analysisId,
        cost: c ? { usd: c.costUsd, unpricedCalls: c.unpricedCalls } : null,
      };
    }),
    before,
  };
}

/** The thread's meal arm, worded: a card's verdicts arrive already composed, never re-derived. */
function mealWithWords(m: MealRecord | undefined, lang: Lang): MealRecord | null {
  if (m === undefined) return null;
  return { ...m, verdictInline: verdictInlineText(m.verdicts, lang), verdictLabels: verdictLabels(m.verdicts, lang) };
}

async function chatPage(deps: EngineDeps, userId: string, opts: { before?: number | null; limit?: number }) {
  const limit = Math.min(PAGE_MAX, Math.max(1, opts.limit ?? PAGE_DEFAULT));
  // One more than asked, to know whether an older page exists without a second query.
  const rows = await deps.store.chatBefore(userId, opts.before ?? null, limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const ids = [...new Set(page.flatMap((m) => (m.kind === "meal" && m.mealId ? [m.mealId] : [])))];
  const meals = new Map((await judged(deps, userId, await deps.store.getMeals(userId, ids))).map((m) => [m.id, m]));
  // The meal arm's verdict words are composed here — the account's language — because the bundle
  // rendering the card holds no i18n catalog (deploy/Dockerfile.web builds with none).
  const lang = (await deps.store.getProfile(userId))?.lang ?? "en";
  return { page, meals, lang, before: more && page.length > 0 ? page[0]!.seq : null };
}

function toEntry(m: ChatMessage, meals: Map<string, MealRecord>, lang: Lang): ChatEntry {
  const base = { id: m.id, seq: m.seq, ts: m.ts };
  if (m.role === "user") {
    if (m.kind === "photo") return { ...base, role: "user", kind: "photo", text: m.text, mealId: m.mealId };
    const held = m.heldState === "held" || m.heldState === "released" ? "waiting" as const
      : m.heldState === "failed" ? "failed" as const : undefined;
    return {
      ...base, role: "user", kind: "text", text: m.text ?? "", clientId: m.clientId, pendingId: m.pendingId,
      ...(held === undefined ? {} : {
        held,
        // The send context a Resend must reproduce. A held send that omitted capturedAt fell back
        // to the server's receiving instant when it ran, so the line's own stamp is that instant here.
        capturedAt: m.heldCapturedAt ?? m.ts,
        ...(m.heldFocusMealId ? { focusMealId: m.heldFocusMealId } : {}),
        ...(m.heldFocusMealNote === true ? { focusMealNote: true as const } : {}),
      }),
    };
  }
  if (m.kind === "meal") {
    return {
      ...base, role: "assistant", kind: "meal", event: m.event ?? "logged", mealId: m.mealId,
      meal: mealWithWords(m.mealId ? meals.get(m.mealId) : undefined, lang), speaker: m.speaker,
    };
  }
  return { ...base, role: "assistant", kind: "text", text: m.text ?? "", speaker: m.speaker };
}
