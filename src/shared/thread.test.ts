import { describe, expect, it, test } from "bun:test";
import type { ChatEntry } from "./contract.ts";
import type { ChatSpeaker } from "./results.ts";
import type { MealRecord } from "./types.ts";
import { scriptedLine } from "./chat.ts";
import { chatRows, fromHistory, hasLiveSuggestions, queuedEntries, keepsItsWords, landedLine, lastMealId, lineIsMeal, mergeThread, moodFor, oneCardPerMeal, oneLiveProposal, pendingIdOf, proposalLive, reconcilePage, livePendings, retirablePendings, unreplacedLines, speakerOf, threadReducer, unansweredFor, visibleEntries, withUnanswered, type ChatResult, type ThreadEntry } from "./thread.ts";

// The Chat screen's reconciliation of three sources of truth — the fetched page, what is on screen,
// and the turns still in flight. Pure, so every rule the design notes record as hard-won is pinned
// here instead of living only in a screen no runner executes.

const meal = (id: string, kcal: number, date = "2026-08-25"): MealRecord => ({
  id, user_id: "u", ts: "2026-08-25T12:00:00.000Z", date, isFood: true, items: [], kcal, protein_g: 0, carbs_g: 0, fat_g: 0,
  satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: null,
});
/** Far enough out that these fixtures are about what they are about, never about the clock (#367). */
const LIVE = "2099-01-01T00:00:00.000Z";
let seq = 0;
const base = () => ({ id: `s${++seq}`, seq, ts: "2026-08-25T12:00:00.000Z" });
const userLine = (text: string, o: { clientId?: string; pendingId?: string } = {}): ChatEntry =>
  ({ ...base(), role: "user", kind: "text", text, clientId: o.clientId ?? null, pendingId: o.pendingId ?? null });
const said = (text: string, speaker: ChatSpeaker | null = null): ChatEntry => ({ ...base(), role: "assistant", kind: "text", text, speaker });
const card = (m: MealRecord | null, mealId = m?.id ?? null, speaker: ChatSpeaker | null = null): ChatEntry =>
  ({ ...base(), role: "assistant", kind: "meal", event: "logged", mealId, meal: m, speaker });

describe("reconcilePage", () => {
  it("supersedes a 'not sent' bubble by exactly the landed line carrying its id, never by its words", () => {
    const failed: ThreadEntry = { id: "c1", role: "user", text: "hi", failed: true };
    const twin: ThreadEntry = { id: "c2", role: "user", text: "hi", failed: true };
    const inflight = new Set(["c1", "c2"]);
    const page = [userLine("hi", { clientId: "c1" }), said("hello")];
    const { next, superseded } = reconcilePage(page, [failed, twin], inflight, false);
    expect(next.map((e) => e.id)).toEqual([page[0]!.id, page[1]!.id, "c2"]);
    // Pure: the caller drains the set; the settled ids are named, the argument untouched.
    expect(superseded).toEqual(["c1"]);
    expect(inflight.has("c1")).toBe(true);
  });

  it("supersedes a bubble still in flight whose line landed on the page, without calling it unanswered", () => {
    // The server writes the words before it answers, so a page fetched mid-send carries the line
    // under its own id while the bubble is still waiting: one copy, the page's, and no notice —
    // the reply is still on its way.
    const waiting: ThreadEntry = { id: "c1", role: "user", text: "two eggs" };
    const page = [userLine("two eggs", { clientId: "c1", pendingId: "p1" })];
    const { next, superseded } = reconcilePage(page, [waiting], new Set(["c1"]), false);
    expect(next.map((e) => e.id)).toEqual([page[0]!.id]);
    expect(superseded).toEqual(["c1"]);
  });

  it("calls a landed proposal unanswered exactly when no card carries its id", () => {
    const failed: ThreadEntry = { id: "c1", role: "user", text: "two eggs", failed: true };
    const none = reconcilePage([userLine("two eggs", { clientId: "c1", pendingId: "p1" })], [failed], new Set(["c1"]), false);
    expect(none.next.at(-1)).toMatchObject({ id: "unanswered:c1", role: "error", kind: "unanswered" });
    // Beside the line it answers — not after a later turn's proposal, where it would read as that turn's.
    const later: ThreadEntry = { id: "a2", role: "assistant", result: { kind: "proposed", pendingId: "p2", analysis: meal("p2", 1), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] } };
    const page = [userLine("two eggs", { clientId: "c1", pendingId: "p1" }), said("unrelated")];
    const placed = reconcilePage(page, [failed, later], new Set(["c1"]), false);
    expect(placed.next.map((e) => e.id)).toEqual([page[0]!.id, "unanswered:c1", page[1]!.id, "a2"]);
    // Two landed proposals with no card: each notice under its own line, whatever order they landed.
    const other: ThreadEntry = { id: "c2", role: "user", text: "a banana", failed: true };
    const two = [userLine("two eggs", { clientId: "c1", pendingId: "p1" }), said("ok"), userLine("a banana", { clientId: "c2", pendingId: "p2" })];
    const both = reconcilePage(two, [other, failed], new Set(["c1", "c2"]), false);
    expect(both.next.map((e) => e.id)).toEqual([two[0]!.id, "unanswered:c1", two[1]!.id, two[2]!.id, "unanswered:c2"]);
    const logged = reconcilePage([userLine("two eggs", { clientId: "c1", pendingId: "p1" }), card(meal("p1", 300))], [failed], new Set(["c1"]), false);
    expect(logged.next.some((e) => e.role === "error")).toBe(false);
    // The id is what is read, so a card whose meal is gone still answers it.
    const gone = reconcilePage([userLine("two eggs", { clientId: "c1", pendingId: "p1" }), card(null, "p1")], [failed], new Set(["c1"]), false);
    expect(gone.next.some((e) => e.role === "error")).toBe(false);
  });

  it("keeps the pages the user scrolled back to above the newest one, and drops them when the thread restarts", () => {
    const older: ThreadEntry = { id: "old", role: "user", text: "yesterday", stored: true };
    const page = [userLine("today")];
    expect(reconcilePage(page, [older], new Set(), true).next.map((e) => e.id)).toEqual(["old", page[0]!.id]);
    expect(reconcilePage(page, [older], new Set(), false).next.map((e) => e.id)).toEqual([page[0]!.id]);
  });

  it("re-points an older page's card at the newest record of the same meal", () => {
    const stale: ThreadEntry = { id: "old", role: "card", event: "logged", mealId: "m1", meal: meal("m1", 100), stored: true };
    const { next } = reconcilePage([card(meal("m1", 200))], [stale], new Set(), true);
    const first = next[0];
    expect(first && first.role === "card" && first.meal?.kcal).toBe(200);
    // A disappearance propagates too: one meal must not read as gone on one card and as 100kcal on another.
    const gone = reconcilePage([card(null, "m1")], [stale], new Set(), true).next[0];
    expect(gone && gone.role === "card" && gone.meal).toBeNull();
  });

  it("tells the lines changing (a scroll) from a record changing (a repaint) from nothing changing (a bail-out)", () => {
    const page = [userLine("hi"), card(meal("m1", 100))];
    const first = reconcilePage(page, [], new Set(), false);
    expect(first.linesChanged).toBe(true);
    expect(first.changed).toBe(true);
    // The same page again, as a fresh fetch would carry it: new objects, same content.
    const same = reconcilePage(page.map((e) => structuredClone(e)), first.next, new Set(), false);
    expect(same.changed).toBe(false);
    const edited = page.map((e) => (e.role === "assistant" && e.kind === "meal" ? { ...e, meal: meal("m1", 250) } : e));
    const again = reconcilePage(edited, first.next, new Set(), false);
    expect(again.linesChanged).toBe(false);
    expect(again.changed).toBe(true);
    const c = again.next[1];
    expect(c && c.role === "card" && c.meal?.kcal).toBe(250);
  });
});

describe("mergeThread", () => {
  it("drops a live proposal once the page carries the card its confirm wrote", () => {
    // A page fetched while the confirm is in flight already has the card (the meal takes the
    // proposal's id); the bubble with its buttons must not stay beside it.
    const proposal: ThreadEntry = { id: "a1", role: "assistant", result: { kind: "proposed", pendingId: "p1", analysis: meal("p1", 1), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] } };
    const other: ThreadEntry = { id: "a2", role: "assistant", result: { kind: "proposed", pendingId: "p2", analysis: meal("p2", 1), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] } };
    const logged = card(meal("p1", 300));
    const next = mergeThread(fromHistory([logged]), [proposal, other], new Set());
    expect(next.map((e) => e.id)).toEqual([logged.id, "a2"]);
  });

  it("keeps a live proposal and a bubble still in flight, and lets an error bubble go with the page", () => {
    const proposal: ThreadEntry = { id: "a1", role: "assistant", result: { kind: "proposed", pendingId: "p1", analysis: meal("p1", 1), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] } };
    const asked: ThreadEntry = { id: "c9", role: "user", text: "and a coffee" };
    const error: ThreadEntry = { id: "e1", role: "error", kind: "analysis-failed" };
    const page = [userLine("hi")];
    const next = mergeThread(fromHistory(page), [proposal, asked, error], new Set(["c9"]));
    expect(next.map((e) => e.id)).toEqual([page[0]!.id, "a1", "c9"]);
  });
});

describe("fromHistory", () => {
  it("keeps who said an assistant line, so Gabie's answers wear her face after a reload", () => {
    const [appLine, coachLine] = fromHistory([said("Logged."), said("About 40g.", "gabie")]);
    expect(appLine).toMatchObject({ role: "assistant", stored: true, result: { kind: "answered", text: "Logged.", speaker: null } });
    expect(coachLine).toMatchObject({ role: "assistant", stored: true, result: { kind: "answered", text: "About 40g.", speaker: "gabie" } });
  });
});

describe("landedLine / unansweredFor", () => {
  it("finds the stored line a bubble landed as, and earns a notice only for a proposal with no card", () => {
    const entries = fromHistory([userLine("two eggs", { clientId: "c1", pendingId: "p1" }), userLine("hi", { clientId: "c2" })]);
    expect(landedLine(entries, "c1")?.text).toBe("two eggs");
    expect(landedLine(entries, "c9")).toBeUndefined();
    expect(unansweredFor(entries, "c1")).toMatchObject({ id: "unanswered:c1", role: "error", kind: "unanswered" });
    expect(unansweredFor(entries, "c2")).toBeNull();
    const logged = fromHistory([userLine("two eggs", { clientId: "c1", pendingId: "p1" }), card(null, "p1")]);
    expect(unansweredFor(logged, "c1")).toBeNull();
  });

  it("places the notice right under the line it answers, and changes nothing when there is none to give", () => {
    const later: ThreadEntry = { id: "a2", role: "assistant", result: { kind: "proposed", pendingId: "p2", analysis: meal("p2", 1), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] } };
    const entries = [...fromHistory([userLine("two eggs", { clientId: "c1", pendingId: "p1" }), said("unrelated")]), later];
    expect(withUnanswered(entries, "c1").map((e) => e.id)).toEqual([entries[0]!.id, "unanswered:c1", entries[1]!.id, "a2"]);
    expect(withUnanswered(entries, "c9")).toBe(entries);
  });
});

describe("lastMealId", () => {
  it("is the newest card's meal when it is today's, null when it is not or is gone, undefined with no card", () => {
    expect(lastMealId([card(meal("m1", 1)), said("ok")], "2026-08-25")).toBe("m1");
    expect(lastMealId([card(meal("m1", 1, "2026-08-24"))], "2026-08-25")).toBeNull();
    // The newest card IS the one the user is looking at; a gone meal there focuses nothing, not the one above.
    expect(lastMealId([card(meal("m0", 1)), card(null, "m1")], "2026-08-25")).toBeNull();
    expect(lastMealId([userLine("hi")], "2026-08-25")).toBeUndefined();
  });
});

describe("fromHistory", () => {
  it("renders a stored photo as a glyph-only bubble, with its caption when it had one", () => {
    const shot = (text: string | null): ChatEntry => ({ ...base(), role: "user", kind: "photo", text, mealId: null });
    expect(fromHistory([shot(null), shot("lunch")])).toMatchObject([
      { role: "user", photo: true, text: null, stored: true },
      { role: "user", photo: true, text: "lunch", stored: true },
    ]);
    // A text line keeps the ids the screen reads back: which bubble it landed for, and what it proposed.
    expect(fromHistory([userLine("hi", { clientId: "c1", pendingId: "p1" })])[0]).toMatchObject({ role: "user", clientId: "c1", pendingId: "p1" });
  });
});

describe("fromHistory — photo bubbles", () => {
  it("carries the meal id on a stored photo bubble, so the screen can fetch the picture", () => {
    const [e] = fromHistory([
      { id: "l1", seq: 1, ts: "2026-09-05T10:00:00.000Z", role: "user", kind: "photo", text: null, mealId: "m1" },
    ]);
    expect(e).toEqual({ id: "l1", role: "user", text: null, photo: true, stored: true, mealId: "m1" });
  });
});

describe("keepsItsWords — #261", () => {
  it("keeps the words of the one refusal a purchase can answer, and of no other", () => {
    expect(keepsItsWords("subscription-required")).toBe(true);
    // Final for this turn: a retry under either cannot work, so a kept bubble would invite one.
    expect(keepsItsWords("cap-exceeded")).toBe(false);
    expect(keepsItsWords("no-food")).toBe(false);
    // Never reaches the question — it takes the `failed` path, where "not sent" is true.
    expect(keepsItsWords("analysis-failed")).toBe(false);
  });

  it("a refused bubble survives the page that drops every other live line, and earns no notice", () => {
    // What the screen holds after a 402: the words, marked, with the id still in flight — and the
    // refusal notice beside them, which IS a moment and goes with the page.
    const refused: ThreadEntry = { id: "c1", role: "user", text: "a bowl of porridge with blueberries", refused: true };
    const notice: ThreadEntry = { id: "e1", role: "error", kind: "subscription-required" };
    // The server kept no line for a refused turn, so the page that lands seconds later carries the
    // meal BEFORE it and nothing of this one. That page is what used to take the words away.
    const page = [userLine("two boiled eggs"), said("Logged.")];
    const { next, superseded } = reconcilePage(page, [refused, notice], new Set(["c1"]), false);
    expect(next.map((e) => e.id)).toEqual([page[0]!.id, page[1]!.id, "c1"]);
    // Nothing settled it: only a stored line carrying its id can, and a refusal leaves none.
    expect(superseded).toEqual([]);
    // And no "unanswered" notice — that belongs to a turn that LANDED and proposed nothing.
    expect(next.some((e) => e.role === "error" && e.kind === "unanswered")).toBe(false);
  });

  it("keeps the ask with the words it answers, and drops a notice belonging to nothing", () => {
    const refused: ThreadEntry = { id: "c1", role: "user", text: "porridge", refused: true };
    // The ask under those words: it carries the buy button, and after the purchase it is the only
    // confirmation the screen gives. Taking it while keeping the words left exactly that hole.
    const ask: ThreadEntry = { id: "e1", role: "error", kind: "subscription-required", for: "c1" };
    // A moment, belonging to no kept bubble: it goes with the page, the way every notice used to.
    const moment: ThreadEntry = { id: "e2", role: "error", kind: "cap-exceeded" };
    const page = [userLine("two boiled eggs"), said("Logged.")];
    const { next } = reconcilePage(page, [refused, ask, moment], new Set(["c1"]), false);
    expect(next.map((e) => e.id)).toEqual([page[0]!.id, page[1]!.id, "c1", "e1"]);
  });

  it("drops the ask once its bubble is retried — one tap takes both", () => {
    // `retry` drains the id and removes the bubble; the ask has nothing left to belong to.
    const ask: ThreadEntry = { id: "e1", role: "error", kind: "subscription-required", for: "c1" };
    const page = [userLine("two boiled eggs")];
    const { next } = reconcilePage(page, [ask], new Set(), false);
    expect(next.map((e) => e.id)).toEqual([page[0]!.id]);
  });
});

describe("oneCardPerMeal — #301", () => {
  // One meal, one place in the thread. The stored thread keeps a card per EVENT — logging writes
  // one, each correction another — and `chatHistory` resolves every one of them to the meal as it
  // is NOW, so two cards for one meal are the same numbers printed twice.
  const upd = (m: MealRecord | null, mealId = m?.id ?? null): ChatEntry =>
    ({ ...base(), role: "assistant", kind: "meal", event: "updated", mealId, meal: m, speaker: null });

  it("keeps one card for a meal, in the FIRST card's place showing the newest (#1752)", () => {
    const first = card(meal("m1", 300));
    const between = userLine("and fix that");
    const second = upd(meal("m1", 870));
    const kept = oneCardPerMeal(fromHistory([first, between, second]));
    expect(kept.map((e) => e.id)).toEqual([second.id, between.id]);
  });

  it("drops the legacy verdict lines under the first card of a corrected meal, and only those (#1752)", () => {
    const first = card(meal("m1", 300));
    const old = said("Sodium is high for one meal: 750 of your 2,000mg.");
    const words = userLine("it's not vegan");
    const second = upd(meal("m1", 870));
    const change = said("Burger 300 → 870kcal.");
    const kept = oneCardPerMeal(fromHistory([first, old, words, second, change]));
    expect(kept.map((e) => e.id)).toEqual([second.id, words.id, change.id]);
  });

  it("drops the stored card under a live result for the same meal, and keeps the live one", () => {
    // The window the screen is actually in between a correction landing and its page arriving.
    const stored = fromHistory([card(meal("m1", 300))]);
    const live: ThreadEntry = {
      id: "a1", role: "assistant",
      result: { kind: "updated", mealId: "m1", analysis: meal("m1", 870), totals: { guessed: false, kcal: 870, protein_g: 40, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 }, date: "2026-08-25", via: "nl", verdictLabels: [], verdictHeadline: null, line: null },
    };
    expect(oneCardPerMeal([...stored, live]).map((e) => e.id)).toEqual(["a1"]);
  });

  it("leaves two different meals, and every line that is not a meal, alone", () => {
    const a = card(meal("m1", 300));
    const b = card(meal("m2", 500));
    const line = userLine("and a coffee");
    const entries = fromHistory([a, line, b]);
    expect(oneCardPerMeal(entries)).toEqual(entries);
  });

  it("keeps every card whose meal is unknown — nothing says they are the same one", () => {
    const gone = fromHistory([card(null), card(null)]);
    expect(oneCardPerMeal(gone)).toHaveLength(2);
  });

  it("treats a re-date as the meal's newest mention, gone meal included", () => {
    const logged = card(meal("m1", 300));
    const moved: ChatEntry = { ...base(), role: "assistant", kind: "meal", event: "redated", mealId: "m1", meal: null, speaker: null };
    expect(oneCardPerMeal(fromHistory([logged, moved])).map((e) => e.id)).toEqual([moved.id]);
  });
});

describe("oneLiveProposal / pendingIdOf — #360", () => {
  const proposal = (id: string, pendingId: string, expiresAt: string = LIVE): ThreadEntry =>
    ({ id, role: "assistant", result: { kind: "proposed", pendingId, analysis: meal(pendingId, 1106), date: "2026-08-25", expiresAt, verdictInline: "", verdictLabels: [] } });
  const totals = { guessed: false, kcal: 1106, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 };
  /** The screen's `replace` on a confirm: the entry becomes the logged card, in its own place. */
  const confirm = (entries: ThreadEntry[], id: string, pendingId: string): ThreadEntry[] => {
    // Annotated, never cast: a field this result grows must break here rather than typecheck green.
    const logged: ThreadEntry = {
      id, role: "assistant",
      result: { kind: "logged", mealId: pendingId, analysis: meal(pendingId, 1106), totals, date: "2026-08-25", hint: "correction", verdictLabels: [], verdictHeadline: null },
    };
    return entries.map((e) => (e.id === id ? logged : e));
  };

  it("leaves one card and no second Log it when a second estimate is confirmed (#360)", () => {
    // The prod turn in #360, verbatim: one plate estimated twice, then "Log it" on the second. The
    // first bubble kept its buttons for a `pendingId` the server had already forgotten about — two
    // offers that looked identical, and nothing said which one the thread was waiting on.
    const first = [...fromHistory([userLine("4 chicken nuggets, 3 breads with humus")]), proposal("a1", "p1")];
    const again = oneLiveProposal([...first, ...fromHistory([userLine("the same plate")]), proposal("a2", "p2")], "en");
    const after = confirm(again, "a2", "p2");
    expect(after.filter((e) => e.role === "assistant" && e.result.kind === "logged")).toHaveLength(1);
    // ONE meal in the diary and ONE card: the older estimate is no longer a proposal at all.
    expect(after.filter((e) => e.role === "assistant" && e.result.kind === "proposed")).toEqual([]);
  });

  it("retires every older estimate in place, saying so — never a silent vanish, never a second card", () => {
    // #385 kept the passed-over estimate as a second card ("Log it too") because its analysis was
    // billed. On the phone that is two open cards, one of them above the conversation the reader
    // has moved on from (review recording, 13 Sep 2026). One live offer, and the retired one keeps
    // its id and its place so nothing moves under the reader's eye: the words the "No" button writes.
    const retired = oneLiveProposal([proposal("a1", "p1"), proposal("a2", "p2")], "en");
    expect(retired.map((e) => e.id)).toEqual(["a1", "a2"]);
    expect(retired[0]).toEqual({ id: "a1", role: "assistant", result: { kind: "answered", text: scriptedLine("dropped", "en") } });
    expect(retired[1]).toEqual(proposal("a2", "p2"));
    // A third lands the same way: nothing but the newest is live.
    const three = oneLiveProposal([...retired, proposal("a3", "p3")], "en");
    expect(three.map((e) => pendingIdOf(e))).toEqual([null, null, "p3"]);
  });

  it("an offer a held message made is never retired, and retires none", () => {
    const held = (id: string, pendingId: string): ThreadEntry => {
      const e = proposal(id, pendingId) as Extract<ThreadEntry, { role: "assistant" }>;
      return { ...e, result: { ...e.result, held: true } as ChatResult };
    };
    const all = [held("h1", "h1"), proposal("a1", "p1"), held("h2", "h2")];
    expect(oneLiveProposal(all, "en")).toBe(all);
    const two = oneLiveProposal([held("h1", "h1"), proposal("a1", "p1"), proposal("a2", "p2")], "en");
    expect(two.map((e) => pendingIdOf(e))).toEqual(["h1", null, "p2"]);
    expect(retirablePendings(two)).toEqual(["p2"]);
  });

  it("the live offer is the newest proposal, not the row the merge happened to place last (#1347)", () => {
    // A chat send ran as a job carries no `pendingId` on its bubble, so `restorePendings` had no
    // say to anchor its card under and placed it at the list's end — after a LATER send's card.
    // Array order then retired the newer proposal and both says read "Not logged" while the
    // superseded meal's card still offered "Log it". `expiresAt` shares the one TTL, so it orders
    // exactly as creation does, whatever position the merge left the row in.
    const older = proposal("a1", "p1", "2026-08-25T10:10:00.000Z");
    const newer = proposal("a2", "p2", "2026-08-25T10:20:00.000Z");
    const retired = oneLiveProposal([newer, older], "en");
    expect(retired.map((e) => e.id)).toEqual(["a2", "a1"]);
    expect(retired[0]).toEqual(newer);
    expect(retired[1]).toEqual({ id: "a1", role: "assistant", result: { kind: "answered", text: scriptedLine("dropped", "en") } });
  });

  it("names every live pending a new estimate is about to retire, so the cancel is real", () => {
    // Read BEFORE the new estimate is appended: "Dropped it." is only true if the row is gone, and
    // nothing on the server expires a proposal early. A plain answer names nothing — the caller
    // asks only when a NEW ESTIMATE has landed, so a question asked beside a live card leaves it.
    const entries = [...fromHistory([userLine("two eggs"), card(meal("m1", 300))]), proposal("a1", "p1")];
    expect(livePendings(entries)).toEqual(["p1"]);
    expect(livePendings(fromHistory([card(meal("m1", 300))]))).toEqual([]);
    expect(entries.map(pendingIdOf).find((id) => id !== null)).toBe("p1");
  });

  it("leaves a thread with one live estimate exactly as it is", () => {
    const entries = [...fromHistory([userLine("two eggs"), said("Anything else?")]), proposal("a1", "p1")];
    expect(oneLiveProposal(entries, "en")).toBe(entries);
  });
});

// The rows a renderer draws, and who they belong to. Pure functions of an entry, so the rule about
// whose face a bubble carries is checked here rather than only on a simulator.

/** An assistant row of any result kind, for the exhaustive walks below. */
const spoke = (result: ChatResult, id = "a1"): ThreadEntry => ({ id, role: "assistant", result });
const proposal: ChatResult = { kind: "proposed", pendingId: "p1", analysis: meal("p1", 300), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] };
const landed: ChatResult = {
  kind: "logged", mealId: "m1", analysis: meal("m1", 300), date: "2026-08-25", hint: "correction",
  verdictLabels: [], verdictHeadline: null,
  totals: { guessed: false, kcal: 300, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 },
};

describe("speakerOf", () => {
  it("names the user, Gabie on every line the chat engines produce, and Calodex on onboarding's", () => {
    expect(speakerOf({ id: "u1", role: "user", text: "hi" })).toBe("user");
    // S9 / overseer: the boards draw no Calodex in Chat — every assistant line the chat and
    // meal-edit engines write is hers, read back from the speaker stored at write time.
    for (const result of [
      { kind: "answered", text: "hi", speaker: "gabie" },
      proposal, landed,
      { kind: "expired" },
      { kind: "not-food" },
    ] as ChatResult[]) {
      expect(speakerOf(spoke(result)), result.kind).toBe("gabie");
    }
    // A live answer before its round trip is hers the same way.
    expect(speakerOf(spoke({ kind: "answered", text: "hi" }))).toBe("gabie");
    // Stored history reads its own speaker: the coach's was written, the app's was not — an onboarding ask
    // or a line the app appended by id carries no speaker and stays the app's.
    expect(speakerOf(fromHistory([said("hi", "gabie")])[0]!)).toBe("gabie");
    expect(speakerOf(fromHistory([said("hi")])[0]!)).toBe("app");
    // A card the engine logged is the coach's; one stored before the column is history is the app's.
    expect(speakerOf(fromHistory([card(meal("m1", 300), null, "gabie")])[0]!)).toBe("gabie");
    expect(speakerOf(fromHistory([card(meal("m1", 300))])[0]!)).toBe("app");
    // A moment is chat-state, and the boards give it no face — hers.
    expect(speakerOf({ id: "e1", role: "error", kind: "offline" })).toBe("gabie");
  });
});

describe("moodFor", () => {
  it("reads the mood off what the bubble IS, not off the copy", () => {
    expect(moodFor({ id: "e1", role: "error", kind: "offline" })).toBe("care");
    expect(moodFor(fromHistory([card(meal("m1", 300))])[0]!)).toBe("cheer");
    expect(moodFor({ id: "u1", role: "user", text: "hi" })).toBe("idle");
    expect(moodFor(spoke(landed))).toBe("cheer");
    expect(moodFor(spoke(proposal))).toBe("think");
    expect(moodFor(spoke({ kind: "answered", text: "hi" }))).toBe("idle");
    expect(moodFor(spoke({ kind: "expired" }))).toBe("care");
    expect(moodFor(spoke({ kind: "not-food" }))).toBe("care");
    expect(moodFor(spoke({ kind: "cap-exceeded", scope: "user" }))).toBe("care");
    expect(moodFor(spoke({ kind: "subscription-required" }))).toBe("care");
    expect(moodFor(spoke({ kind: "analysis-failed" }))).toBe("care");
    expect(moodFor(spoke({ kind: "not-onboarded" }))).toBe("care");
  });
});

describe("visibleEntries", () => {
  it("drops an answered turn that changed nothing — the server keeps no line for it either", () => {
    const kept = spoke({ kind: "answered", text: "Updated." }, "a1");
    const silent = spoke({ kind: "answered", text: "" }, "a2");
    expect(visibleEntries([kept, silent]).map((e) => e.id)).toEqual(["a1"]);
  });

  it("keeps a photo bubble with no caption — an empty answer is the assistant's case, not the user's", () => {
    const photo: ThreadEntry = { id: "u1", role: "user", text: null, photo: true };
    expect(visibleEntries([photo])).toEqual([photo]);
  });

  it("shows one card per meal, so a corrected meal is not announced twice", () => {
    const entries = fromHistory([card(meal("m1", 300)), card(meal("m1", 150))]);
    expect(visibleEntries(entries)).toHaveLength(1);
  });
});

describe("hasLiveSuggestions", () => {
  const withChips = (suggestions: string[]): ThreadEntry => spoke({ kind: "answered", text: "hi", suggestions });

  it("is true only when the NEWEST row is a live answer carrying chips", () => {
    expect(hasLiveSuggestions([withChips(["what next?"])])).toBe(true);
    expect(hasLiveSuggestions([])).toBe(false);
    expect(hasLiveSuggestions([spoke({ kind: "answered", text: "hi" })])).toBe(false);
    expect(hasLiveSuggestions([withChips([])])).toBe(false);
    // A stored line only ever carries chips when the merge kept THIS turn's live result onto it
    // (#1347, a send that ran as a job) — and that IS the live answer, so the chips stay.
    expect(hasLiveSuggestions([{ id: "a1", role: "assistant", result: { kind: "answered", text: "hi", suggestions: ["x"] }, stored: true }])).toBe(true);
    // Once the user has sent again the row is gone.
    expect(hasLiveSuggestions([withChips(["x"]), { id: "u1", role: "user", text: "more" }])).toBe(false);
  });
});

describe("threadReducer", () => {
  const one: ThreadEntry = { id: "a", role: "user", text: "one" };
  const two: ThreadEntry = { id: "b", role: "user", text: "two" };

  it("pushes, replaces in place and removes, without touching the list it was given", () => {
    const prev = [one];
    expect(threadReducer(prev, { kind: "push", entry: two })).toEqual([one, two]);
    const swap = spoke({ kind: "answered", text: "hi" }, "a");
    expect(threadReducer([one, two], { kind: "replace", id: "a", entry: swap })).toEqual([swap, two]);
    expect(threadReducer([one, two], { kind: "remove", id: "a" })).toEqual([two]);
    expect(prev).toEqual([one]);
  });

  it("marks one user bubble, and never an assistant line that happens to share the id", () => {
    // Two markers, two sentences: `failed` never reached the server, `refused` was read and answered.
    expect(threadReducer([one, two], { kind: "mark", id: "a", as: "failed" })).toEqual([{ ...one, failed: true }, two]);
    expect(threadReducer([one, two], { kind: "mark", id: "b", as: "refused" })).toEqual([one, { ...two, refused: true }]);
    const said = spoke({ kind: "answered", text: "hi" }, "a");
    expect(threadReducer([said], { kind: "mark", id: "a", as: "failed" })).toEqual([said]);
  });

  it("prepends an older page, dropping anything already on screen", () => {
    const older = [userLine("older"), userLine("overlap")];
    const onScreen = fromHistory([older[1]!]);
    const next = threadReducer(onScreen, { kind: "earlier", page: older });
    expect(next.map((e) => e.id)).toEqual([older[0]!.id, older[1]!.id]);
  });

  it("places the notice a landed turn earns under the line it answers, and gives the same list back when there is none", () => {
    const thread = fromHistory([userLine("two eggs", { clientId: "c1", pendingId: "p1" })]);
    expect(threadReducer(thread, { kind: "unanswered", clientId: "c1" }).at(-1))
      .toMatchObject({ id: "unanswered:c1", role: "error", kind: "unanswered" });
    const plain = fromHistory([userLine("hi", { clientId: "c2" })]);
    expect(threadReducer(plain, { kind: "unanswered", clientId: "c2" })).toBe(plain);
  });
});

describe("proposalLive — #367", () => {
  const at = Date.parse("2026-08-25T12:30:00.000Z");

  it("stops offering the button once the moment the server named has passed", () => {
    expect(proposalLive("2026-08-25T12:30:00.001Z", at)).toBe(true);
    // The boundary belongs to the server: at the instant it named, `getPending` already refuses.
    expect(proposalLive("2026-08-25T12:30:00.000Z", at)).toBe(false);
    expect(proposalLive("2026-08-25T12:00:00.000Z", at)).toBe(false);
  });

  it("keeps the button when the moment cannot be read, because the server is the authority", () => {
    // The opposite fallback to `entitlementLive`, deliberately. There, an unreadable date must not
    // unlock a paid feature; here it must not RETIRE a proposal the server would still honour —
    // the analysis behind it is already billed, and re-describing the plate spends another.
    expect(proposalLive("not a date", at)).toBe(true);
    expect(proposalLive("", at)).toBe(true);
  });
});

// #608. A line the server deleted goes, and so does every card that answered it — a delete on a
// photo line is a delete of the meal. A text line takes nothing with it.
describe("line-removed", () => {
  const meal = { id: "m1", user_id: "u", ts: "2026-09-11T10:00:00.000Z", date: "2026-09-11", isFood: true, items: [], kcal: 1, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, verdicts: {}, healthScore: null, confidence: "high" as const, notes: "", corrected: false, model: "t" };
  const entries: ThreadEntry[] = [
    { id: "p1", role: "user", text: null, photo: true, stored: true, mealId: "m1" },
    { id: "c1", role: "card", event: "logged", mealId: "m1", meal, stored: true },
    { id: "t1", role: "user", text: "half that", stored: true, clientId: null, pendingId: null },
    { id: "c2", role: "card", event: "updated", mealId: "m1", meal, stored: true },
    { id: "a1", role: "assistant", result: { kind: "answered", text: "ok" }, stored: true },
  ];

  test("a photo line takes its meal's cards with it", () => {
    const next = threadReducer(entries, { kind: "line-removed", id: "p1", mealId: "m1" });
    expect(next.map((e) => e.id)).toEqual(["t1", "a1"]);
  });

  test("a text line goes alone", () => {
    const next = threadReducer(entries, { kind: "line-removed", id: "t1", mealId: null });
    expect(next.map((e) => e.id)).toEqual(["p1", "c1", "c2", "a1"]);
  });
});

// #608. An edited caption is the same line with new words: the page carries it, and the screen
// must repaint it rather than keep the stale text because no line was added or removed.
describe("reconcilePage repaints an edited user line", () => {
  test("a stored user line whose text changed is a change", () => {
    const current: ThreadEntry[] = [{ id: "p1", role: "user", text: "rice", photo: true, stored: true, mealId: "m1" }];
    const page: ChatEntry[] = [{ id: "p1", seq: 1, ts: "2026-09-11T10:00:00.000Z", role: "user", kind: "photo", text: "rice, and an egg", mealId: "m1" }];
    const r = reconcilePage(page, current, new Set(), false);
    expect(r.changed).toBe(true);
    const line = r.next.find((e) => e.id === "p1");
    expect(line && line.role === "user" ? line.text : null).toBe("rice, and an egg");
  });
});

describe("lineIsMeal — a line IS its meal (#608)", () => {
  it("is true for a stored photo line with a meal, and for a typed line whose proposal was logged", () => {
    const photo: ThreadEntry = { id: "u1", role: "user", text: null, photo: true, stored: true, mealId: "m1" };
    const typed: ThreadEntry = { id: "u2", role: "user", text: "two eggs", stored: true, clientId: "c2", pendingId: "p2" };
    const entries: ThreadEntry[] = [photo, typed, ...fromHistory([card(meal("p2", 300))])];
    expect(lineIsMeal(photo, entries)).toBe(true);
    // The confirmed meal carries the proposal's id: the card with it is what says "logged".
    expect(lineIsMeal(typed, entries)).toBe(true);
    // Still held, or never a meal: the line goes alone. Review recording, 13 Sep 2026 — the
    // typed yogurt's long-press offered "Remove this message? Numbers stay." over a logged meal.
    expect(lineIsMeal(typed, [photo, typed])).toBe(false);
    expect(lineIsMeal({ id: "u3", role: "user", text: "hello", stored: true }, entries)).toBe(false);
    expect(lineIsMeal({ id: "u4", role: "user", text: null, photo: true, stored: true, mealId: null }, entries)).toBe(false);
  });
});

describe("queuedEntries (#708)", () => {
  it("draws what the outbox holds as the user's own lines, after the thread, waiting or held", () => {
    const at = "2026-09-17T08:00:00.000Z";
    const out = queuedEntries([
      { id: "q1", userId: "u", kind: "photo", text: null, photos: ["file:///a.jpg"], capturedAt: at },
      { id: "q2", userId: "u", kind: "text", text: "a banana", photos: [], capturedAt: at, held: { kind: "cap-exceeded", scope: "user" } },
    ]);
    expect(out).toEqual([
      { id: "q1", role: "user", text: null, photo: true, queued: { photos: ["file:///a.jpg"] } },
      { id: "q2", role: "user", text: "a banana", queued: { photos: [], held: { kind: "cap-exceeded", scope: "user" } } },
    ]);
    // Not about a meal, and not a stored line: nothing a page reconciles against, nothing to act on.
    expect(visibleEntries(out)).toEqual(out);
    expect(out.every((e) => !("stored" in e && e.stored))).toBe(true);
  });

  it("does not draw a waiting line the thread already has: the first attempt landed, only its answer was lost", () => {
    const at = "2026-09-17T08:00:00.000Z";
    const thread = fromHistory([userLine("a banana", { clientId: "q1" })]);
    const out = queuedEntries([{ id: "q1", userId: "u", kind: "text", text: "a banana", photos: [], capturedAt: at }], thread);
    expect(out).toEqual([]);
    // A live bubble still on screen for the same turn is the same line: one row, one entrance.
    const live = queuedEntries([{ id: "c1", userId: "u", kind: "text", text: "a pear", photos: [], capturedAt: at }], [{ id: "c1", role: "user", text: "a pear" }]);
    expect(live).toEqual([]);
    // Held is another matter: it heads the queue and waits on a decision, so it is always drawn.
    const held = queuedEntries([{ id: "q1", userId: "u", kind: "text", text: "a banana", photos: [], capturedAt: at, held: { kind: "outcome-unknown" } }], thread);
    expect(held.map((e) => e.id)).toEqual(["q1"]);
  });
});

describe("a kept turn that stands in for a held line", () => {
  const stored = fromHistory([{ id: "m1", seq: 1, ts: "2026-10-04T08:00:00.000Z", role: "user", kind: "text", text: "two eggs", clientId: "c1", pendingId: null, held: "failed" }]);
  const kept = [{ id: "m1", userId: "u1", kind: "text" as const, text: "two eggs", photos: [], capturedAt: "2026-10-04T08:00:00.000Z", replacesLineId: "m1" }];

  it("is drawn in the line's place, though it carries the line's own id", () => {
    expect(unreplacedLines(stored, kept)).toEqual([]);
    expect(queuedEntries(kept, stored).map((e) => e.id)).toEqual(["m1"]);
  });

  it("gives the line back when it is gone", () => expect(unreplacedLines(stored, [])).toEqual(stored));
});

// calodex#1516: a live offer stands under the words that made it, wherever the thread is re-read.
describe("a live offer's place after a page", () => {
  const offer = (id: string, pendingId: string): ThreadEntry => ({
    id, role: "assistant",
    result: { kind: "proposed", pendingId, analysis: meal(pendingId, 300), date: "2026-08-25", expiresAt: LIVE, verdictInline: "", verdictLabels: [] },
  });
  const ids = (entries: ThreadEntry[]) => entries.map((e) => e.id);

  it("goes under its own line, not to the end, when later messages are on the page", () => {
    const page = fromHistory([userLine("two eggs", { pendingId: "p1" }), userLine("how much protein is left?"), said("Plenty.")]);
    const next = mergeThread(page, [offer("a1", "p1")], new Set());
    expect(ids(next)).toEqual([page[0]!.id, "a1", page[1]!.id, page[2]!.id]);
    expect(ids(mergeThread(page, next, new Set()))).toEqual(ids(next));
  });

  it("stands each of two offers under its own words", () => {
    const page = fromHistory([userLine("two eggs", { pendingId: "p1" }), userLine("a toast", { pendingId: "p2" })]);
    const next = mergeThread(page, [offer("a2", "p2"), offer("a1", "p1")], new Set());
    expect(ids(next)).toEqual([page[0]!.id, "a1", page[1]!.id, "a2"]);
  });

  it("keeps its words from reading as answered by the line after them", () => {
    const page = fromHistory([userLine("two eggs", { pendingId: "p1" }), said("Anything else?")]);
    const next = mergeThread(page, [offer("a1", "p1")], new Set());
    expect(chatRows(next)[0]).toMatchObject({ kind: "me", state: "ok", outcome: { id: "a1" } });
  });

  it("reads a line that names no offer as before: the offer stands last", () => {
    const page = fromHistory([userLine("two eggs"), said("Anything else?")]);
    expect(ids(mergeThread(page, [offer("a1", "p1")], new Set()))).toEqual([page[0]!.id, page[1]!.id, "a1"]);
  });

  it("never reads a logged meal's words as 'No' for a line that came before its card", () => {
    const page = fromHistory([userLine("two eggs", { pendingId: "p1" }), said("Anything else?"), card(meal("p1", 300))]);
    expect(chatRows(page)[0]).toMatchObject({ kind: "me", state: "ok", outcome: null });
  });

  // calodex#1519: the offer can be on screen before the send fails, or arrive after the notice.
  it("earns no 'unanswered' notice while its offer is live, whichever came first", () => {
    const page = fromHistory([userLine("two eggs", { clientId: "c1", pendingId: "p1" })]);
    const first = mergeThread(page, [offer("a1", "p1")], new Set());
    expect(unansweredFor(first, "c1")).toBeNull();
    expect(withUnanswered(first, "c1")).toBe(first);
    const notice = withUnanswered(page, "c1");
    expect(ids(mergeThread(notice, [offer("a1", "p1")], new Set()))).toEqual([page[0]!.id, "a1"]);
  });

  it("gets no notice from a page that reads a failed send whose offer is already on screen", () => {
    const failed: ThreadEntry = { id: "c1", role: "user", text: "two eggs", failed: true };
    const { next } = reconcilePage([userLine("two eggs", { clientId: "c1", pendingId: "p1" })], [failed, offer("a1", "p1")], new Set(["c1"]), false);
    expect(next.map((e) => e.role)).toEqual(["user", "assistant"]);
  });
});
