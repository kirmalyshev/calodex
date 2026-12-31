// Chat — Calodex's thread and the shared composer (`#/chat`, W7 #94).
//
// The boards are `product/design/pro/web/chat*.html` + `states-*.html`: a quiet column of lines —
// mine right and tinted, the app's left — with the coach's `.say` block carrying his name on
// his FIRST line and his disc beside his NEWEST one; a meal as a card of name, kcal and verdict dots;
// a proposal as `Logging to today — look right?` with `Log it`/`No`; a coach answer's macro bar
// when the server sends `focus`; and the kept turns' photos dimmed under an "couldn't reach"
// line that offers `Send again`. The turn machinery is `shell.ts`'s — this file is the drawing.

import { MAX_UPLOAD_BYTES, PHOTO_KEEP_MAX_EDGE, PHOTO_KEEP_QUALITY } from "../../shared/contract.ts";
import { shellCopyFor } from "../../shared/app/shell-copy.ts";
import { mealCopyFor } from "../../shared/app/meal-copy.ts";
import { updateCopyFor } from "../../shared/app/update-copy.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { localDate } from "../../shared/dates.ts";
import { proposalLead } from "../../shared/app/proposal-lead.ts";
import { queuedTurnAt } from "../../shared/outbox.ts";
import { orderThread } from "../../shared/thread-order.ts";
import { fromHistory, proposalLive, threadRows } from "../../shared/thread-rows.ts";
import { logCopyFor } from "../../shared/app/log-copy.ts";
import { foodSearchCopyFor } from "../../shared/app/food-search-copy.ts";
import { foodSearchSheet } from "./food-search.ts";
import { numbersSheet } from "./numbers.ts";
import { numbersCopyFor } from "../../shared/app/numbers-copy.ts";
import { STARTER_ICONS, chatScreenCopyFor, coachRowIcon, starterRows } from "../../shared/app/chat-copy.ts";
import { countText, spellUnit, wholeNumbers, kcalNumbers, UNIT_KCAL, LANG_TAG } from "../../shared/lang.ts";
import type { IconName } from "../../shared/ui/icons.ts";
import type { CoachFocus, MealProposed, MealRecord } from "@eait/shared";
import type {
  DayResponse,
  AttachPhotosResponse, MessageResponse, PendingMealsResponse, PhotoLast, ProfileResponse,
} from "@eait/shared/contract";
import { ApiError, Unauthenticated, api, apiBlob } from "../api.ts";
import { fillCopy as fill } from "../copy.ts";
import { blobSrc, eaitIconEl, fitHero, gramMacsEl, optionRowEl, verdictListEl } from "../kit.ts";
import { failureOf, liveSend, noAnswer, outbox } from "../outbox.ts";
import { chatDraftPlace, chatDrafts } from "../draft-keep.ts";
import { appliedAt, shrinkPhotos } from "../photo.ts";
import { updateFor } from "../queue.ts";
import {
  COPY, MESSAGE, cachedProfile, dayPickerButton, PENDING, Said, clear, composerRow, el, flush,
  dropKept, failBadge, heldProposal, kept, keptLineEl, keptNotice, lang, lastThreadEntries, findMeal, mealLine, outstandingTurn, readThread,
  MEAL_PHOTOS, proposalCard, profile, refusalWords, keepHeld, sendOrKeep, setHeldProposal, setRedraw, smallCta, takeCarried, takeTurn, timeFmt, names, noteHeldOffers, type Frame,
} from "../shell.ts";
import {
  PAYWALL_AFTER_ANALYSIS_HASH, POST_ANALYSIS_DELAY_MS, clearPostAnalysisPaywall,
  hasPostAnalysisPaywall, postAnalysisPaywallDue,
} from "../free-analyses.ts";
import { attachMic } from "../voice.ts";

const copy = () => chatScreenCopyFor(lang);

// The LIVE answer's extras — the suggestion rows and the macro bar — drawn under the line it
// wrote: the stored entry keeps only the words, so the answer's own result carries them until a
// newer turn retires them. Matched onto the newest assistant line of the same words.
// Module-scoped so it outlives the screen: coming back from another tab keeps them (#1229).
let liveAnswer: { text: string; suggestions: string[]; focus: CoachFocus | null } | null = null;
/** A reader up in older lines (`chat-latest`): where each scroller stood, and how many rows she had seen. */
let readerUp: { tops: number[]; seen: number } | null = null;

/** How often an open Chat reads the thread while a held message is being answered. */
const HELD_POLL_MS = 3000;

export async function chatScreen(frame: Frame): Promise<HTMLElement> {
  // ONE TURN AT A TIME ACROSS SCREENS, not only within one: wait for the turn still out, so the
  // thread drawn below already holds what it did.
  const outstanding = outstandingTurn();
  if (outstanding !== null) await outstanding;
  // Only the photo checks read it, and the server is their authority either way — so an account the
  // server holds no profile for (403) still gets its thread and its composer.
  const me = await profile().catch(() => null);
  // Whose turns this browser is keeping (#708). Without a profile nothing is kept: a turn that
  // cannot be sent is worded as a lost answer, as it was.
  const uid = me?.profile.user_id ?? null;
  // The coach's name is the profile's own `coachName` (#149), never a Localized copy — the
  // bundle holds no catalog to build one from. A profile that failed to load draws NO name.
  const coachName = (): string | null => me?.coachName ?? null;
  const offerLead = (date: string): string =>
    proposalLead(lang, date, me?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const wrap = el("section", "chat");
  // `#/chat?focus=<mealId>` — the meal-edit entry W5's logged card and W6's "…" both take
  // (`meal-edit.html`): the meal's own card leads, the coach names what he read, and the composer
  // corrects it — every send carries `focusMealId` so the turn is a correction, not a new meal.
  const focusId = new URLSearchParams(location.hash.split("?")[1] ?? "").get("focus");
  const focusMeal = focusId === null || me === null ? null
    : (await findMeal(focusId, me.timezone).catch(() => null))?.meal ?? null;
  // Where this composer sends is where its unfinished state belongs: plain chat, or this one meal.
  // An unfound focus falls back to plain exactly as the send below does.
  const draftPlace = chatDraftPlace(focusMeal?.id ?? null);
  const thread = el("div", "thread-holder");
  // Announced, not only shown: a refusal only the sighted can see is silence to everybody else.
  const notice = el("p", "");
  notice.setAttribute("role", "alert");
  notice.hidden = true;
  const tell = (words: string | null, silent = false): void => {
    notice.textContent = words ?? "";
    notice.hidden = words === null;
    notice.classList.toggle("notice", words !== null);
    notice.classList.toggle("visually-hidden", words !== null && silent);
  };
  // A refusal's words live INSIDE her held bubble (`chat-held`), so a second visible line of them
  // would say it twice. It is still SAID — the same words to the alert, out loud, not drawn again.
  const announce = (words: string): void => tell(words, true);




  // Which stored lines the rise has already played for — a redraw animates what is NEW, not the
  // whole thread again (the boards play the column once, on arrival).
  const seen = new Set<string>();
  const rise = (key: string, i: number): string =>
    seen.has(key) ? "" : (seen.add(key), ` rise dly-${Math.min(i, 13)}`);
  let postPayTimer: ReturnType<typeof setTimeout> | null = null;

  // The composer's state is LIVE, not a draw-time snapshot (#4336): the mic reads both through
  // getters, so a job landing or the focus changing cannot leave it open in a locked box.
  // The lock is the iOS filter (chat.tsx): only a job still READING or WAITING owns the box —
  // a failed, refused or answered one is over, and the composer answers again (v-rv1106).
  const mealUpdating = (): boolean => {
    if (focusMeal === null) return false;
    const job = updateFor(focusMeal.id);
    return job !== undefined && (job.state === "reading" || job.state === "waiting");
  };
  // ONE lock expression for the composer: a focused meal still reading, or this composer's own
  // turn still out. draw() and arm() both assign it, and the mic reads the same answer.
  const lockedSend = (): boolean => mealUpdating() || outstandingTurn() !== null;
  const composerPlaceholder = (): string => mealUpdating() ? updateCopyFor(lang).mealUpdating
    : focusMeal !== null ? mealCopyFor(lang).composeHint
    : lastThreadEntries().length === 0 || coachName() === null ? copy().composerAsk
    : copy().composerThread;

  // THE CONTRACT TYPE, IMPORTED — never a structural type written here.
  let heldPoll: ReturnType<typeof setTimeout> | null = null;
  // Reads can answer out of order: an older paint is never put over a newer one.
  let issued = 0;
  /** What the thread on screen was drawn from, so a poll that found nothing new leaves it alone. */
  let drawn = "";
  /** The offers held messages made: each stands under its own line. Kept when a read fails. */
  let heldOffers: MealProposed[] = [];
  const draw = async (poll = false): Promise<void> => {
    // A failed read is still THROWN, after the drawing: a turn that wrote and could not re-read says
    // so (#529). Only what is drawn in the meantime changed.
    let unread: unknown = null;
    // Forgotten when an ordinary draw starts: if a poll overtakes it, the poll must paint.
    if (!poll) drawn = "";
    const mine = ++issued;
    try {
      // The memory write is ordered inside readThread, across every reader of the thread — this
      // screen's own counter orders only what it PAINTS.
      await readThread();
    } catch (err) {
      if (err instanceof Unauthenticated) throw err;
      unread = err;
    }
    // The open offers in the same pass: an offer adds no line, so only the two together say what a
    // line's `pendingId` stands for. Read AFTER the thread, or an answer landing between is missed.
    const offers = await api<PendingMealsResponse>(PENDING).catch(() => null);
    // A newer draw began meanwhile: it paints, this one would put older lines back.
    if (mine !== issued) return;
    if (offers !== null) { noteHeldOffers(offers.proposals); heldOffers = offers.proposals.filter((p) => p.held === true); }
    const entries = lastThreadEntries();
    const keptLines = uid === null ? [] : outbox.entries.filter((e) => e.userId === uid && !liveSend(e.id));
    /** A line that proposed a meal and has neither a card nor an answer under it, offers unread: not timed out. */
    const last = entries.findLastIndex((e) => e.role === "user" && e.kind === "text" && e.pendingId !== null);
    const proposing = entries[last];
    const offerUnread = offers === null && proposing?.role === "user" && proposing.kind === "text"
      && proposing.pendingId !== heldProposal()?.pendingId && entries[last + 1]?.role !== "assistant"
      && !entries.some((e) => e.role === "assistant" && e.kind === "meal" && e.mealId === proposing.pendingId)
      ? proposing.id : null;

    // With access, a waiting message is being answered: read again until the answer is under it.
    if (heldPoll !== null) clearTimeout(heldPoll);
    heldPoll = offerUnread !== null || (cachedProfile()?.entitlement.active === true && entries.some((e) => e.role === "user" && e.kind === "text" && e.held === "waiting"))
      ? setTimeout(() => { if (wrap.isConnected && outstandingTurn() === null) void draw(true).catch(() => {}); }, HELD_POLL_MS)
      : null;

    // The proposal's clock is the server's own (#367): a confirm off the thread's meal list is
    // done; past `expiresAt` the card stands without its offers, the timed-out line where they
    // sat (`chat-expired`'s draw). An unreadable moment stays live — the analysis is billed.
    // A described meal is answered with an offer, which adds no line: only her line's `pendingId`
    // says so. Read the offers before calling that line timed out.
    const pending = heldProposal()?.pendingId;
    if (pending !== undefined && entries.some((e) => e.kind === "meal" && e.mealId === pending)) setHeldProposal(null);
    heldOffers = heldOffers.filter((p) => !entries.some((e) => e.role === "assistant" && e.kind === "meal" && e.mealId === p.pendingId));
    const single = heldProposal();
    const held = single !== null && heldOffers.some((p) => p.pendingId === single.pendingId) ? null : single;
    const heldTimedOut = held !== null && !proposalLive(held.expiresAt, Date.now());

    const from = JSON.stringify([entries, held?.pendingId, heldTimedOut, offerUnread, heldOffers.map((p) => p.pendingId)]);
    if (poll && from === drawn) return;
    drawn = from;

    const list = el("ul", "thread");
    // #1520, Telegram's thread: HER bubble carries what happened to her send — the meal it logged,
    // the proposal it made, the refusal or failure it met — and Calodex's lines are his bubbles. The
    // grouping (2/8 px, inner corners, the icon and the tail on a run's last line) is the CSS's,
    // off the siblings; this loop only decides what each bubble holds.
    let lastMe: HTMLElement | null = null;
    let idx = 0;
    // The newest line that proposed a meal: the only one whose proposal can have timed out
    // unanswered rather than been retired by a newer one (the phone's `lastTyped`, #282).
    const lastProposing = entries.findLastIndex((e) => e.role === "user" && e.kind === "text" && e.pendingId !== null);
    // The rows are the phone's own (`threadRows`): her bubble and what became of it, or a line of his.
    const stored = new Map(entries.map((e) => [e.id, e]));
    // A failed line that a kept turn stands in for is drawn once, as that turn.
    const replaced = new Set(keptLines.flatMap((e) => e.replacesLineId ?? []));
    const offered = (pendingId: string | null) => heldOffers.find((p) => p.pendingId === pendingId);
    const offerCard = (p: MealProposed): HTMLElement => proposalCard(p, turn, {
      lead: offerLead(p.date), accept: copy().proposalAccept, decline: copy().proposalDecline,
      ...(proposalLive(p.expiresAt, Date.now()) ? {} : { expired: copy().expired }),
    }, { settled: () => { heldOffers = heldOffers.filter((o) => o.pendingId !== p.pendingId); } });
    type Bubble = { id: string; at: number; mine: boolean; li: HTMLElement };
    const bubbles: Bubble[] = [];
    const placed = new Set<string>();
    for (const row of threadRows(fromHistory(entries))) {
      const entry = stored.get(row.entry.id)!;
      if (replaced.has(entry.id)) continue;
      const add = (li: HTMLElement) => bubbles.push({ id: entry.id, at: Date.parse(entry.ts), mine: entry.role === "user" || entry.kind === "meal", li });
      if (entry.role === "user") {
        const next = row.kind === "me" && row.outcome !== null ? stored.get(row.outcome.id) : undefined;
        const li = el("li", `me${entry.kind === "photo" ? " pic" : ""}${rise(entry.id, idx++)}`);
        if (entry.kind === "photo") {
          const hero = el("div", "hero");
          li.append(hero);
          if (entry.mealId !== null) photoInto(hero, entry.mealId);
          if (entry.text !== null) li.append(el("p", "cap", entry.text));
        } else {
          li.append(el("p", "said", entry.text));
        }
        // The meal her send logged rides IN her bubble, its time the bubble's time.
        const meal = next?.role === "assistant" && next.kind === "meal" ? next : null;
        if (meal !== null) {
          li.classList.add("mealb");
          if (meal.meal !== null) li.append(mealCard(meal.meal, false, entry.kind === "photo"));
          else li.append(el("p", "dl m", mealLine(null)));
        }
        // "No" on her proposal (`chat-proposal-no`): his scripted "Dropped it." is HER bubble's
        // refused "Not logged" — her words stay, the results went, nothing reached the diary.
        if (row.kind === "me" && row.state === "refused") {
          li.classList.add("refused");
          const dl = el("div", "dl");
          dl.append(el("i", "ico i-alert-circle"), copy().phone.notLogged);
          li.append(dl);
        }
        const ts = el("div", "ts", timeFmt(new Date((meal ?? entry).ts), meal?.meal?.logged_zone));
        // Its proposal is gone with nothing answering it (no card, no reply, not held): it timed
        // out, and after a reload that is all the page can know. Her failed send, as on the phone:
        // the red ! and Resend; the line is stored, so the ! offers Resend alone.
        const offer = entry.kind === "text" && meal === null ? offered(entry.pendingId) : undefined;
        if (offer !== undefined) {
          placed.add(offer.pendingId);
          li.classList.add("mealb");
          li.append(offerCard(offer), ts);
        } else if (entry === entries[lastProposing] && entry.id !== offerUnread && entry.kind === "text" && entry.pendingId !== held?.pendingId
          && next === undefined
          && !entries.some((e) => e.role === "assistant" && e.kind === "meal" && e.mealId === entry.pendingId)) {
          const words = entry.text;
          const resend = (): void => sendText(words, true);
          const act = el("div", "act");
          act.append(smallCta(copy().resend, resend), ts);
          li.classList.add("failed");
          li.append(act, failBadge(entry.id, resend));
        } else if (entry.kind === "text" && entry.held === "failed") {
          // Held without access and its turn ended with no answer: her failed send. Resend is ONE
          // send that names this line; the server drops the line in the write that keeps the words.
          const line = entry;
          const resend = (): void => turn(async () => {
            // With no account read there is nowhere to keep her words: nothing is touched.
            if (uid === null) throw new Said(COPY.somethingWrong);
            // The line's own id the first time, so another tab or device is answered as a replay.
            if (!outbox.entries.some((e) => e.userId === uid && e.replacesLineId === line.id)) {
              await outbox.add({
                id: line.id, userId: uid, kind: "text", text: line.text, photos: [], replacesLineId: line.id,
                capturedAt: line.capturedAt ?? line.ts,
                ...(line.focusMealId ? { focusMealId: line.focusMealId } : {}),
                ...(line.focusMealNote ? { focusMealNote: true as const } : {}),
              });
            }
            void flush();
          }, false);
          const act = el("div", "act");
          act.append(smallCta(copy().resend, resend), ts);
          li.classList.add("failed");
          li.append(act, failBadge(entry.id, resend, (): void => turn(async () => { await api(MESSAGE(line.id), { method: "DELETE" }); }, false)));
        } else {
          li.append(ts);
        }
        // No action row on a thread line (#173): an edit is the meal detail's Correct, a delete its
        // ⋯ menu's.
        add(li);
        lastMe = li;
      } else if (entry.kind === "meal") {
        // A card with no line of hers above is still hers.
        const li = el("li", `me mealb${rise(entry.id, idx++)}`);
        if (entry.meal !== null) li.append(mealCard(entry.meal, false, true));
        else li.append(el("p", "dl m", mealLine(null)));
        li.append(el("div", "ts", timeFmt(new Date(entry.ts), entry.meal?.logged_zone)));
        add(li);
        lastMe = li;
      } else {
        // An assistant line — the coach's, or the app's own (`states-offline`'s stored line) — is a
        // bubble on his side either way, the time inside it.
        const li = el("li", `them${rise(entry.id, idx++)}`);
        const live = liveAnswer !== null && entry.speaker === "gabie" && entry.text === liveAnswer.text
          && entry === entries.findLast((e) => e.role === "assistant" && e.kind === "text") ? liveAnswer : null;
        li.append(sayBlock((col) => {
          // The live answer's bar leads the words when the server sent `focus`.
          if (live !== null && live.focus !== null) col.append(focusBar(live.focus));
          col.append(el("p", "say-p", entry.text), el("div", "ts", timeFmt(new Date(entry.ts))));
        }));
        add(li);
      }
    }

    // Standalone cards and suggestions belong to the end of the stored conversation.
    const addReply = (id: string, li: HTMLElement) =>
      bubbles.push({ id, at: bubbles.at(-1)?.at ?? -Infinity, mine: false, li });
    // The proposal a live turn is holding is HER bubble too: under the words that made it, or on
    // its own when those words are not on this page.
    const lastLine = entries.at(-1);
    if (held !== null && heldTimedOut && lastMe !== null && lastLine?.role === "user" && lastLine.kind === "text") {
      // Past its clock the offer is a failed send, never a card under a dead question: her words,
      // the red ! and Resend (`states-not-sent`), the same turn as the phone's.
      const words = lastLine.text;
      const resend = (): void => { if (lockedSend()) return; setHeldProposal(null); sendText(words, true); };
      const drop = (): void => { setHeldProposal(null); void draw(); };
      const act = el("div", "act");
      act.append(smallCta(copy().resend, resend));
      const ts = lastMe.querySelector(":scope > .ts");
      if (ts !== null) act.append(ts);
      lastMe.classList.add("failed");
      lastMe.append(act, failBadge(held.pendingId, resend, drop));
    } else if (held !== null) {
      const card = proposalCard(held, turn, {
        lead: offerLead(held.date), accept: copy().proposalAccept, decline: copy().proposalDecline,
        ...(heldTimedOut ? { expired: copy().expired } : {}),
      });
      const last = entries.at(-1);
      if (lastMe !== null && last !== undefined && last.role === "user") {
        lastMe.classList.add("mealb");
        lastMe.querySelector(":scope > .ts")?.before(card);
      } else {
        const li = el("li", `me mealb${rise(`prop:${held.pendingId}`, idx++)}`);
        li.append(card, el("div", "ts", timeFmt(new Date())));
        addReply(held.pendingId, li);
      }
    }

    // An offer whose words are not on this page stands on its own, as the live one does.
    for (const p of heldOffers) {
      if (placed.has(p.pendingId) || entries.some((e) => e.role === "user" && e.kind === "text" && e.pendingId === p.pendingId)) continue;
      const li = el("li", `me mealb${rise(`prop:${p.pendingId}`, idx++)}`);
      li.append(offerCard(p), el("div", "ts", timeFmt(new Date())));
      addReply(p.pendingId, li);
    }

    // The live answer's suggestion rows — the option card, under the line they follow.
    const lastEntry = entries.at(-1);
    if (liveAnswer !== null && liveAnswer.suggestions.length > 0 &&
        lastEntry !== undefined && lastEntry.kind === "text" && lastEntry.role === "assistant" &&
        lastEntry.speaker === "gabie" && lastEntry.text === liveAnswer.text) {
      const li = el("li", `them sug${rise("sug", idx++)}`);
      li.append(optCard(liveAnswer.suggestions.map((s) => ({ icon: coachRowIcon(s, lang), text: s })), sendText));
      addReply("sug", li);
    }

    // KEPT FOR LATER (#708): her bubble, and what is happening to it ON it —
    // pending (a clock: the outbox sends it on its own), failed (the red !, Resend; nothing will
    // send it again by itself) or refused (the server's reason inside, and Resend or Delete; the
    // turns behind it go on without it). Calodex never speaks for her send, and her words never go back to the field.
    const local = keptLines.map((e) => {
      // Resend and Delete are the outbox's own writes, never a live composer turn: their drain
      // still runs INSIDE this turn with the controls locked, the way it did before #4650.
      const resend = (): void => turn(async () => { if (e.held === undefined) { await flush(); } else { await outbox.resend(e.id, uid!); } }, false);
      // Deleting a held turn drops it; nothing was waiting on it, so the flush is only a courtesy.
      const drop = (): void => turn(async () => { await dropKept(e); void flush(); }, false);
      const li = keptLineEl(e, "li", { resend, drop });
      li.className += rise(e.id, e.held ? 0 : idx++);
      const at = queuedTurnAt(e);
      return { rows: [{ id: e.id, at, mine: true, li }], at, sending: e.held === undefined };
    });
    for (const bubble of orderThread(bubbles, local, {
      id: (b) => b.id, at: (b) => b.at, mine: (b) => b.mine,
    })) list.append(bubble.li);

    // The FIRST OPEN (`chat-empty`): the coach's greeting and the three starters, only while the stored
    // thread holds nothing — the greeting's say is a line of his too, first AND newest then.
    if (entries.length === 0 && keptLines.length === 0) {
      const hi = el("li", `them${rise("greeting", idx++)}`);
      hi.append(sayBlock((col) => col.append(el("p", "d say-hi", copy().greeting), el("div", "ts", timeFmt(new Date())))));
      const card = el("li", `them opts${rise("starters", idx++)}`);
      card.append(optCard(
        starterRows(me?.profile ?? { barriers: null, situations: null, goal: null }, lang)
          .map((s) => ({ icon: STARTER_ICONS[s.key], text: s.text })),
        sendText,
      ));
      list.append(hi, card);
    }

    // The meal-edit head (`web/meal-edit.html`): the meal's card with its photo thumb, then her
    // opener — the items and grams she read, and the ask. Live lines, like the greeting: the
    // stored thread is untouched.
    if (focusMeal !== null) {
      // Her meal, as hers, with the × that leaves the correction for the plain thread.
      const li = el("li", `me mealb focus-meal${rise(`focus:${focusMeal.id}`, idx++)}`);
      const leave = el("a", "ib fx") as HTMLAnchorElement;
      leave.href = "#/chat";
      leave.setAttribute("aria-label", logCopyFor(lang).close);
      leave.append(el("i", "ico i-x"));
      li.append(leave, mealCard(focusMeal, true), el("div", "ts", timeFmt(new Date(focusMeal.ts), focusMeal.logged_zone)));
      const say = el("li", `them${rise(`focus-say:${focusMeal.id}`, idx++)}`);
      say.append(sayBlock((col) => {
        // Her weakest guess, named as the board names it: the two biggest reads. The join word
        // is CLDR's own conjunction for the language, not a literal.
        const items = new Intl.ListFormat(LANG_TAG[lang], { type: "conjunction" }).format(
          [...focusMeal.items].sort((a, b) => b.grams - a.grams).slice(0, 2)
            .map((i) => i.typed ? i.name : fill(mealCopyFor(lang).itemAmount, {
              amount: `${wholeNumbers(lang)(i.grams)}${spellUnit(lang, "g")}`, item: i.name,
            })));
        col.append(el("p", "say-p", fill(mealCopyFor(lang).correctOpener, { items })));
      }));
      list.append(li, say);
    }

    // The whole column could not be read and nothing is held: the boards' centred failed state.
    if (unread !== null && entries.length === 0 && keptLines.length === 0) {
      const fail = el("div", "chatfail");
      const say = el("div", "say");
      const col = el("div", "");
      col.append(el("p", "saytitle", copy().loadFailed));
      const again = smallCta(copy().tryAgain, () => turn(async () => {}));
      col.append(again);
      say.append(eaitIconEl(), col);
      fail.append(say);
      clear(thread).append(fail);
      throw unread;
    }
    // His mark on the LAST of each run of his bubbles only; the older ones keep the slot's room.
    for (const li of list.querySelectorAll<HTMLElement>(":scope > li.them")) {
      const next = li.nextElementSibling;
      const icon = li.querySelector(":scope > .say > .eait");
      if (icon !== null && next !== null && next.matches("li.them:not(.opts, .sug)")) {
        const gap = el("span", "saygap"); gap.setAttribute("aria-hidden", "true");
        icon.replaceWith(gap);
      }
    }
    // The scroller is the list on a wide page and the page column (`.wmain`) on a narrow one, so
    // both are read and both are set — once the list is in the document, when `.wmain` is findable.
    const scrollers = (): HTMLElement[] =>
      [list, list.closest<HTMLElement>(".wmain")].filter((e): e is HTMLElement => e !== null);
    const away = (sc: HTMLElement): boolean => sc.scrollHeight - sc.scrollTop - sc.clientHeight > 48;
    clear(thread).append(list);
    // The newest line is the bottom anchor — land on it on every draw, and again when a
    // photo finishes arriving (a blob's decode can change scrollHeight after the draw).
    const bottom = () => { for (const sc of scrollers()) sc.scrollTop = sc.scrollHeight; };
    const attached = (fn: () => void, tries = 30): void => {
      if (list.isConnected) fn(); else if (tries > 0) requestAnimationFrame(() => attached(fn, tries - 1));
    };
    const up = readerUp;
    attached(() => {
      // Telegram's rule (`chat-latest`): a reader up in older lines keeps her place when a row
      // lands, and a round ↓ with the count of unseen rows brings her to the newest.
      if (up === null) { bottom(); requestAnimationFrame(bottom); } else scrollers().forEach((sc, k) => { sc.scrollTop = up.tops[k] ?? sc.scrollTop; });
      const unseen = up === null ? 0 : list.children.length - up.seen;
      const jump = unseen > 0 ? el("button", "jump") as HTMLButtonElement : null;
      if (jump !== null) {
        jump.type = "button";
        jump.setAttribute("aria-label", copy().newest);
        jump.append(el("i", "ico i-chevron-down"), el("b", "n", String(unseen)));
        jump.addEventListener("click", () => { readerUp = null; bottom(); jump.remove(); });
        thread.append(jump);
      }
      for (const sc of scrollers()) sc.addEventListener("scroll", () => {
        if (!list.isConnected) return;
        if (scrollers().some(away)) readerUp = { tops: scrollers().map((x) => x.scrollTop), seen: readerUp?.seen ?? list.children.length };
        else { readerUp = null; jump?.remove(); }
      });
    });
    list.addEventListener("load", (ev) => {
      if ((ev.target as HTMLElement).tagName === "IMG") bottom();
    }, true);
    // The composer's prompt is the empty thread's ask until a line is in it — a focused meal with
    // a job running reads "This meal is updating" and Send stays off until it lands (#1347).
    words.placeholder = composerPlaceholder();
    words.setAttribute("aria-label", words.placeholder);
    send.disabled = lockedSend();
    armTell();
    if (outstandingTurn() !== null) {
      for (const b of list.querySelectorAll<HTMLButtonElement>(".act button, .failmenu button, .opt, .prop button")) {
        if (!b.disabled) { b.disabled = true; b.dataset.held = ""; }
      }
    }
    voice?.sync();
    const cur = cachedProfile() ?? me;
    if (uid !== null && cur !== null && hasPostAnalysisPaywall(uid) && postAnalysisPaywallDue(cur) && held === null) {
      if (postPayTimer === null) {
        postPayTimer = setTimeout(() => {
          postPayTimer = null;
          if (!wrap.isConnected || !location.hash.startsWith("#/chat")) return;
          const latest = cachedProfile() ?? cur;
          if (!postAnalysisPaywallDue(latest)) { clearPostAnalysisPaywall(uid); return; }
          clearPostAnalysisPaywall(uid);
          location.hash = PAYWALL_AFTER_ANALYSIS_HASH;
        }, POST_ANALYSIS_DELAY_MS);
      }
    }
    if (unread !== null) throw unread;
  };

  // One write, then the thread AS THE SERVER NOW HAS IT — `takeTurn` is the machinery, and this
  // screen hands it its own notice and redraw.
  // ONE TURN AT A TIME, held here because every path to a turn comes through: a redraw mid-turn
  // brings back controls the turn never disabled.
  const turn = (write: () => Promise<string | void>, typed = true): void => {
    if (outstandingTurn() !== null) return;
    takeTurn(wrap, tell, draw, uid, write, undefined, () => {
      // The turn's own redraw drew these while it was still out.
      for (const b of wrap.querySelectorAll<HTMLButtonElement>("button[data-held]")) b.disabled = false;
      arm();
    }, typed);
    voice?.sync();
  };

  // ── The pieces ────────────────────────────────────────────────────────────────────────────

  /** The coach's bubble (#1520): the app icon beside it (#2813) — the CSS shows it on a run's
      last line only — and no name line. `body` fills the bubble. */
  const sayBlock = (body: (col: HTMLElement) => void): HTMLElement => {
    const say = el("div", "say");
    const col = el("div", "bub");
    body(col);
    say.append(eaitIconEl(), col);
    return say;
  };

  /** A meal's thread card (`chat.html`): name, kcal at d22, the gram chips, the verdict dots.
      `thumb` is the meal-edit sheet's form — its photo at 52px beside the name (`meal-edit.html`). */
  const mealCard = (meal: MealRecord, thumb = false, named = true): HTMLElement => {
    const card = el("div", "card");
    const head = el("div", "row between");
    // A typed meal's bubble already says it in her words; the name is drawn under a photo only.
    head.append(el("b", "", named ? names(meal.items) : ""));
    const num = el("span", "num");
    num.append(el("b", "d d22", kcalNumbers(lang)(meal.kcal)), el("span", "m t12", `${UNIT_KCAL[lang]}`));
    head.append(num);
    // The focus sheet draws the meal's photo at 52px in a row beside the name-and-macs block;
    // the dots run full-width under it (meal-edit.html).
    const headWrap = thumb && (meal.photos ?? 0) > 0 ? el("div", "row frow") : null;
    const col = headWrap !== null ? el("div", "fcol") : null;
    if (headWrap !== null) {
      const img = el("img", "f-thumb") as HTMLImageElement;
      img.alt = "";
      headWrap.append(img, col!);
      card.append(headWrap);
      void apiBlob(`/meals/${encodeURIComponent(meal.id)}/photos/0`).then(async (blob) => {
        if (!img.isConnected) return;
        img.src = await blobSrc(blob);
      }).catch(() => {});
    } else {
      card.append(head);
    }
    // The chips' figures come from the kit's `gramChips` — "34g" spelled by the kit's own unit
    // table, not a retyped template here.
    const grams = gramMacsEl({ protein: meal.protein_g, carbs: meal.carbs_g, fat: meal.fat_g });
    const macs = el("div", "pl-macs");
    macs.append(grams);
    if (col !== null) col.append(head, macs); else card.append(macs);
    if (meal.label) card.append(el("div", "muted", COPY.labelRead));
    // The dots' words are the payload's own `verdictLabels` — this bundle holds no catalog (#145).
    const vs = verdictListEl((meal.verdictLabels ?? []).map((v) => ({ tone: v.tone, words: v.label })));
    if (vs !== null) card.append(el("div", "hr"), vs);
    return card;
  };

  /** The coach bar (`chat-coach`): the macro's chip and label, "54 of 109g", the fill capped. */
  const focusBar = (focus: CoachFocus): HTMLElement => {
    const noun = copy().macroLabels[focus.nutrient];
    const mb = el("div", "mb");
    const head = el("div", "row between");
    const name = el("span", "row mb-name");
    name.append(el("i", `ico i-${focus.nutrient}`), noun);
    // "{value} of {target}g" as the table's two halves, the eaten figure bold like the board's:
    // `macroEaten` then `macroTarget`, and no split on the template itself.
    const figure = el("span", "num mb-num");
    const fig = focus.nutrient === "kcal" ? kcalNumbers(lang) : wholeNumbers(lang);
    figure.append(el("b", "", fill(copy().macroEaten, { value: fig(focus.eaten) })),
      " ", fill(copy().macroTarget, {
        target: fig(focus.target),
        unit: focus.nutrient === "kcal" ? UNIT_KCAL[lang] : spellUnit(lang, "g"),
      }));
    head.append(name, figure);
    const bar = el("div", "bar");
    const fillEl = el("i", "grow");
    fillEl.style.width = `${Math.min(100, focus.target > 0 ? (focus.eaten / focus.target) * 100 : 0)}%`;
    bar.append(fillEl);
    mb.append(head, bar);
    return mb;
  };

  /** The option card — a `.card.flat` of `.opt` rows; a starter or a suggestion, tapped, is sent. */
  const optCard = (rows: { icon: IconName; text: string }[], onPick: (text: string) => void): HTMLElement => {
    const card = el("div", "card flat");
    for (const r of rows) {
      const opt = optionRowEl({ text: r.text, icon: r.icon, tag: "button", chevron: true }) as HTMLButtonElement;
      opt.addEventListener("click", () => onPick(r.text));
      card.append(opt);
    }
    return card;
  };

  /** A stored photo into its hero — bearer bytes as a DATA URL, never a token in a src. */
  const photoInto = (hero: HTMLElement, mealId: string): void => {
    void apiBlob(`/meals/${encodeURIComponent(mealId)}/photos/0`).then(async (blob) => {
      if (!hero.isConnected) return;
      const img = el("img", "") as HTMLImageElement;
      img.alt = "";
      img.src = await blobSrc(blob);
      fitHero(hero, img, 4 / 3);
      hero.prepend(img);
    }).catch(() => { /* a photo that won't read draws the hero's own paper */ });
  };

  /** A starter or a suggestion is just the words — the same send the composer performs. */
  const sendText = (text: string, retry = false): void => {
    if (mealUpdating()) return;
    turn(async () => {
      const saved = await sendHers({
        id: crypto.randomUUID(), userId: uid ?? "", kind: "text", text, photos: [],
        capturedAt: new Date().toISOString(),
        ...(focusMeal !== null ? { focusMealId: focusMeal.id } : {}),
      }, retry);
      return saved;
    }, false);
  };

  /** The boards' busy state ("web-chat-busy", #70): HER line is a thread line from the instant she
      taps Send — words or the photo's own thumb and caption — and under it his mark with the three
      typing dots. The draw that follows the send replaces both; the caller's finally removes them
      for the path that never reaches one. */
  const showBusy = (entry: Parameters<typeof sendOrKeep>[0]): (() => void) => {
    const listEl = wrap.querySelector<HTMLElement>(".thread");
    if (listEl === null) return () => {};
    const mine = el("li", `me rise dly-0${entry.kind === "photo" ? " pic" : ""}`);
    if (entry.kind === "photo") {
      const hero = el("div", "hero");
      const src = entry.photos[0] === undefined ? null : URL.createObjectURL(entry.photos[0]);
      if (src !== null) {
        const img = el("img", "") as HTMLImageElement;
        img.src = src;
        img.alt = "";
        img.addEventListener("load", () => URL.revokeObjectURL(src), { once: true });
        fitHero(hero, img, 4 / 3);
        hero.append(img);
      }
      mine.append(hero);
      if (entry.text !== null) mine.append(el("p", "cap", entry.text));
    } else {
      mine.append(el("p", "said", entry.text ?? ""));
    }
    mine.append(el("div", "ts", timeFmt(new Date())));
    const theirs = el("li", "them");
    const dots = el("div", "dots");
    dots.setAttribute("aria-label", fill(copy().phone.typing, { coach: coachName() ?? "Calodex" }));
    dots.append(el("i", ""), el("i", ""), el("i", ""));
    theirs.append(sayBlock((col) => col.append(dots)));
    listEl.append(mine, theirs);
    for (const sc of [listEl, listEl.closest<HTMLElement>(".wmain")].filter((e): e is HTMLElement => e !== null)) {
      sc.scrollTop = sc.scrollHeight;
    }
    return () => { mine.remove(); theirs.remove(); };
  };

  /** Send her turn. A refusal stays HER bubble (#1520): kept held, the reason drawn on it with
      Delete, and her words never go back to the field. */
  const sendHers = async (
    entry: Parameters<typeof sendOrKeep>[0], retry = false,
    onSafe?: () => void | Promise<void>,
  ): Promise<string | void> => {
    readerUp = null; // her own send lands her on the newest line (Telegram's rule)
    const unbusy = showBusy(entry);
    try {
      return await sendOrKeep(entry, { onResult: rememberLive, retry, ...(onSafe ? { onSafe } : {}) });
    } catch (err) {
      if (!(err instanceof ApiError) || uid === null) throw err;
      await keepHeld(entry, failureOf(err));
      // The kept line inside her bubble is the saying (`chat-held`) — announced, never a second
      // reason line under the thread.
      announce(refusalWords(err));
      return;
    } finally {
      unbusy();
    }
  };

  /** The live answer, remembered until the next turn — the chips and the bar need its extras. */
  const rememberLive = (r: MessageResponse | PhotoLast): void => {
    liveAnswer = r.kind === "answered"
      ? { text: r.text, suggestions: r.suggestions ?? [], focus: r.focus ?? null }
      : null;
  };

  // THE ONE COMPOSER (the boards' row): the camera round, the pill field, the send round.
  // `multiline` — the same opt-in Home takes (#170): the field wraps and grows to the
  // `.compose textarea.box` cap, then scrolls (ieat-app#1289).
  const comp = composerRow(coachName() !== null
    ? copy().composerThread : copy().composerAsk, { multiline: true });
  const { picker, words, send, chips } = comp;
  // Telegram's attach (#1520): a paperclip, not the upload round.
  comp.add.replaceChildren(el("i", "ico i-paperclip"));
  const cfield = words.parentElement!;
  /** What is attached, in the order it was picked: chips above the field, nothing sent until Send. */
  let attached: File[] = [];
  /** Photos a send has taken over. They stay out of the draft while the send is out; a throw hands
      them back, while a kept or answered send has its own owner. */
  let sendingPhotos: readonly File[] = [];
  /** The repeat key the focused meal's upload goes out under (kirmalyshev-org/calodex_app#5893),
      bound to exactly the attached list: a pick or a removal invalidates it, the draft's photos
      row carries it across a reload, and a failure the server ANSWERED rotates it — because once()
      replays what the first try settled, and 'too many' must not outlive the list it answered. */
  let attachKey: string | undefined;
  const draftPhotos = (): File[] =>
    sendingPhotos.length === 0 ? [...attached] : attached.filter((photo) => !sendingPhotos.includes(photo));
  /** Persist the composer's unfinished state under this account alone. Best-effort: a full or
      refused store must not break the composer, and the error never carries what she typed. */
  // Nothing is written until the person changes something (#1476): the opening arm() only draws,
  // or a composer whose read FAILED would delete the rows it could not read. `photosUnknown` is
  // that failed read exactly: typing then writes the words row alone, and the stored photos row
  // is left in place until she picks or removes an attachment, or sends.
  let draftDirty = false;
  let photosUnknown = false;
  const saveDraft = (): Promise<void> => {
    if (uid === null || !draftDirty) return Promise.resolve();
    // The key rides along so a cross-tab rewrite of the photos row keeps it when the list is the
    // one it was sealed for (#1476) — never when a send holds photos out, since the saved list is
    // then a part of what the key was bound to.
    const keyParam = sendingPhotos.length === 0 ? attachKey : undefined;
    return chatDrafts.save(uid, draftPlace, words.value, photosUnknown ? null : draftPhotos(), keyParam).catch((err: unknown) => console.warn("chat draft: save failed", err));
  };
  const clearDraft = async (): Promise<void> => {
    if (uid === null) return;
    await chatDrafts.clear(uid, draftPlace).catch((err: unknown) => console.warn("chat draft: clear failed", err));
  };
  const typeLabel = (f: File): string => (f.type.split("/")[1] ?? "file").toUpperCase().replace("JPEG", "JPG");
  const sizeLabel = (n: number): string => {
    const nf = new Intl.NumberFormat(LANG_TAG[lang], { maximumFractionDigits: 1 });
    return n >= 1024 * 1024 ? `${nf.format(n / 1024 / 1024)} MB` : `${nf.format(Math.max(1, Math.round(n / 1024)))} KB`;
  };
  /** The composer as the mode says: the chips, the send's colour, and its NAME for what this press sends. */
  const armTell = (): void => {
    for (const b of wrap.querySelectorAll<HTMLButtonElement>(".fs-tell")) b.disabled = lockedSend();
    for (const x of chips.querySelectorAll<HTMLButtonElement>("button")) x.disabled = lockedSend();
  };
  const arm = (): Promise<void> => {
    chips.replaceChildren(...attached.map((f) => {
      const chip = el("span", "chip");
      const label = el("span", "");
      label.append(el("b", "", f.name), el("em", "", `${typeLabel(f)} · ${sizeLabel(f.size)}`));
      const x = el("button", "") as HTMLButtonElement;
      x.type = "button";
      x.disabled = lockedSend();
      x.setAttribute("aria-label", fill(shellCopyFor(lang).removeFile, { name: f.name }));
      x.append(el("i", "ico i-x"));
      x.addEventListener("click", () => { attached = attached.filter((a) => a !== f); attachKey = undefined; draftDirty = true; arm(); });
      chip.append(el("i", "ico i-file"), label, x);
      return chip;
    }));
    chips.hidden = attached.length === 0;
    cfield.classList.toggle("on", attached.length > 0 || words.value.trim() !== "");
    send.disabled = lockedSend();
    armTell();
    // Send's NAME says what this press does — words, or the photos that are attached — because
    // the arrow does not.
    send.setAttribute("aria-label", attached.length > 0 ? COPY.sendPhoto : shellCopyFor(lang).composerSend);
    voice?.sync();
    return saveDraft();
  };
  // The mic (#570, on-device only since calodex_app#4105): takes Send's slot while there is nothing
  // to send, sits left of it otherwise — and only once the server's `voice.input` switch is on.
  const voice = me?.voiceInputOnDevice === true
    ? attachMic({
      form: comp.form, field: cfield, words, send, add: comp.add,
      armed: () => attached.length > 0 || words.value.trim() !== "",
      onChange: () => { draftDirty = true; arm(); },
      placeholder: composerPlaceholder,
      enabled: () => !lockedSend(),
    })
    : null;
  // A draft is the account's own, read back before the first draw of the composer. A failed read is
  // an empty composer, never somebody else's words: the store key and the row both name the user.
  const keptDraft = uid === null ? null : await chatDrafts.load(uid, draftPlace).catch((err: unknown) => {
    console.warn("chat draft: read failed", err);
    photosUnknown = true;
    return null;
  });
  if (keptDraft !== null) {
    words.value = keptDraft.text;
    attached = [...keptDraft.photos];
    attachKey = keptDraft.photoKey;
  }
  const attach = (files: File[]): void => {
    attached = [...attached, ...files];
    attachKey = undefined;
    draftDirty = true;
    photosUnknown = false;
    arm();
  };
  picker.addEventListener("change", () => { attach([...(picker.files ?? [])]); picker.value = ""; });
  words.addEventListener("input", () => { draftDirty = true; arm(); });
  words.addEventListener("paste", (e) => {
    const images = [...(e as ClipboardEvent).clipboardData?.files ?? []].filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    attach(images);
  });
  comp.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (lockedSend()) return;
    const files = attached;
    const text = words.value.trim();
    if (files.length === 0 && text === "") return;
    // THE SERVER'S NUMBERS, off the profile, never compiled in: they differ between environments,
    // and a person should hear "too many" before the upload rather than after it.
    if (me !== null && files.length > 0) {
      const { maxPhotosPerMeal } = me.limits;
      const stored = focusMeal?.photos ?? 0;
      // A list that carries its sent key is the repeat of an upload, not a new try: its photos may
      // already BE in the stored count, so adding them again here refuses the only send that could
      // answer — and removing one then sends a new key, doubling one. The server decides it.
      if (attachKey === undefined && stored + files.length > maxPhotosPerMeal) { tell(fill(COPY.photosMax, { n: wholeNumbers(lang)(maxPhotosPerMeal) })); return; }
    }
    // The list AND its key are taken together HERE, at the press, before the first await (#1488):
    // a photo picked during the shrink invalidates attachKey, and minting after that await would
    // bind the new key to the old list — or lose a restored key the repeat should go out under.
    // `key` is what the upload uses; attachKey and the row's seal follow it only while the
    // composer's list is still the one that was sent.
    const uploadKey = files.length > 0 && focusMeal !== null ? (attachKey ??= crypto.randomUUID()) : undefined;
    turn(async () => {
      liveAnswer = null;
      // What goes up is the resized frame — the byte cap weighs it, not what was picked.
      const quality = PHOTO_KEEP_QUALITY;
      const edge = PHOTO_KEEP_MAX_EDGE;
      const shrunk = await shrinkPhotos(files, quality, edge, me?.limits.maxUploadBytes ?? MAX_UPLOAD_BYTES);
      const compress = appliedAt(files, shrunk, quality);
      const maxEdge = appliedAt(files, shrunk, edge);
      if (me !== null && shrunk.reduce((n, f) => n + f.size, 0) > me.limits.maxUploadBytes) throw new Said(COPY.photoTooLarge);
      // Several files are ANGLES OF ONE MEAL, `photo` fields like the app's.
      const form = new FormData();
      for (const f of shrunk) form.append("photo", f);
      if (compress !== undefined) form.append("compression", String(compress));
      if (maxEdge !== undefined) form.append("maxEdge", String(maxEdge));
      if (files.length > 0 && focusMeal !== null) {
        // ANGLES ON THE FOCUSED MEAL, not a new turn: the sheet's upload posts to the meal's own
        // collection — the words in the box stay for the correction turn that reads them. The photos
        // STAY in the draft while the upload is out: no answer or a reload hands them back to the
        // composer, and the repeat goes under the SAME key, so the meal gains them once. They leave
        // the draft only when the server answered 'attached'.
        const key = uploadKey!;
        // Durable BEFORE the POST, like the outbox write — but the key goes either way: the seal only
        // carries it across a reload, and a keyless send that lands with its answer lost is one no
        // later key can ever take back. Sealed only while the composer's list is still the sent one:
        // a pick during the shrink has the row holding MORE than this list already, and writing the
        // sent list over it would cost the picked photo its row.
        form.append("clientId", key);
        const stillSentList = (): boolean => attached.length === files.length && attached.every((f, i) => f === files[i]);
        if (uid !== null && stillSentList()) await chatDrafts.sealKey(uid, draftPlace, files, key).catch((err: unknown) => console.warn("chat draft: key seal failed", err));
        try {
          await arm();
          await api<AttachPhotosResponse>(MEAL_PHOTOS(focusMeal.id), { method: "POST", body: form });
          // Only the SENT files leave: a photo picked while the upload was out was never the
          // server's, and emptying the composer would drop it without a word (#1488).
          attached = attached.filter((f) => !files.includes(f));
          attachKey = undefined;
          // The answered send IS a change: the photos left the composer, and after a reload that
          // restored the draft untouched the gate would otherwise hold this arm() back — the row
          // would stay, key and all, and the chip would be back at the next draw (#1476).
          draftDirty = true;
          arm();
          return;
        } catch (e) {
          await arm();
          // The rotation is only for the list that was SENT: a photo picked while the upload was
          // out already invalidated the key, and sealing the send-time list here would write it
          // over the draft's row — the new photo gone at a reload, and a key the composer's list
          // does not match (#1488). A changed list carries no key at all; the next Send mints one.
          if (e instanceof ApiError && !noAnswer(e) && stillSentList()) {
            // The server ANSWERED: the turn is settled under this key and a repeat of it only replays
            // the stored answer — 'too-many' included, which the person may have removed a photo over.
            // The next try is a new turn even for the very same list. A failure with NO answer keeps
            // the key — an offline fetch, and an edge 5xx with no body of ours alike: nobody knows
            // whether the server took the photos, and the same key is what makes the repeat cost
            // nothing. The unknown keeps today's words either way.
            attachKey = crypto.randomUUID();
            if (uid !== null) void chatDrafts.sealKey(uid, draftPlace, files, attachKey).catch((err: unknown) => console.warn("chat draft: key rotation failed", err));
          }
          // KNOWN LIMIT (#1488): the server keeps a turn's answer for TURN_OUTCOME_TTL_MS (24 h). A
          // repeat of THIS list after that reads a settled refusal, rotates, and lands the photos a
          // second time — the whole sent list again on the meal, visible and removable, nothing billed. Left
          // as it is on purpose: the exact fix is a client_id column on the meal's photos, and the
          // window (answer lost AND the same untouched draft sent a day later) costs less than that.
          throw e;
        }
      }
      // The field gives the words up once the turn is SAFE — durable in the outbox first, or answered
      // by the server when that store refused — her bubble already carries them ("web-chat-busy", #70).
      // It takes them back only when the send throws before the turn ever took the line.
      const clearForSend = async (): Promise<void> => {
        words.value = ""; voice?.sent();
        await arm();
        // Cleared whole only when the composer truly holds nothing: a photo picked while this send
        // was shrinking or on the wire is still hers, the arm() above just wrote ITS row, and wiping
        // draft rows here would cost it to a reload before the answer (#1498).
        if (draftPhotos().length === 0) await clearDraft();
      };
      if (files.length > 0) {
        sendingPhotos = files;
        try {
          const saved = await sendHers({
            id: crypto.randomUUID(), userId: uid ?? "", kind: "photo", text: text === "" ? null : text, photos: shrunk, compress, maxEdge,
            capturedAt: new Date().toISOString(),
          }, false, clearForSend);
          // Same rule as the focused upload: a pick during this send is hers to keep (#1488).
          attached = attached.filter((f) => !files.includes(f));
          arm();
          return saved;
        } catch (e) { sendingPhotos = []; words.value = text; draftDirty = true; await arm(); throw e; }
        finally { sendingPhotos = []; }
      }
      try {
        return await sendHers({
          id: crypto.randomUUID(), userId: uid ?? "", kind: "text", text, photos: [],
          capturedAt: new Date().toISOString(),
          ...(focusMeal !== null ? { focusMealId: focusMeal.id } : {}),
        }, false, clearForSend);
      } catch (e) { words.value = text; draftDirty = true; await arm(); throw e; }
    }, false);
  });
  arm();

  // A PROPOSAL OUTLIVES THE PAGE (#530). `held` is page memory, so a reload, a sign-in round trip or
  // a closed tab lost the card while the server still held the proposal, and describing the meal
  // again is a second paid analysis. Read back once, when this screen opens holding nothing: the
  // newest the server holds, which `draw` drops like any other once a card in the thread answers it.
  // A failed read is no card, as before.
  if (heldProposal() === null) {
    const offers = (await api<PendingMealsResponse>(PENDING).catch(() => null))?.proposals ?? [];
    noteHeldOffers(offers);
    setHeldProposal(offers.findLast((p) => p.held !== true) ?? null);
  }
  // Offline, the screen still opens: on the thread it last had, the turns it is keeping, and a
  // composer that keeps what is sent.
  await draw().catch((err: unknown) => { if (err instanceof Unauthenticated) throw err; });
  // A queued turn answered while this screen is up redraws it: the logged meal, the held refusal.
  setRedraw(async () => {
    if (!wrap.isConnected) return;
    await draw();
    if (notice.textContent === kept()) tell(keptNotice(uid));
  });
  // The web's + (the boards' "+ Log"): a button in the top bar that opens the phone's chooser over
  // a veil — Photo (the file picker), Search, Text (the composer, focused) and Numbers. It turns
  // into an ink Close above the veil; Esc or a click on the veil closes it too.
  const logBtn = el("button", "cp-log") as HTMLButtonElement;
  logBtn.type = "button";
  logBtn.setAttribute("aria-haspopup", "menu");
  logBtn.setAttribute("aria-label", shellCopyFor(lang).logMeal);
  const logFace = (open: boolean): void => {
    logBtn.classList.toggle("cp-close", open);
    logBtn.setAttribute("aria-expanded", String(open));
    logBtn.replaceChildren(el("i", `ico i-${open ? "x" : "plus"}`), open ? shellCopyFor(lang).closeLog : COPY.logButton);
  };
  logFace(false);
  let veil: HTMLElement | null = null;
  const closeLog = (): void => { veil?.remove(); veil = null; logFace(false); };
  const onKey = (e: KeyboardEvent): void => {
    if (!wrap.isConnected) { removeEventListener("keydown", onKey); return; }
    if (e.key === "Escape" && veil !== null) closeLog();
  };
  addEventListener("keydown", onKey);
  const tile = (icon: IconName, label: string, go: () => void): HTMLElement => {
    const t = el("button", "cp-tile") as HTMLButtonElement;
    t.type = "button";
    t.setAttribute("role", "menuitem");
    t.append(el("i", `ico i-${icon}`), el("b", "", label));
    t.addEventListener("click", () => { closeLog(); go(); });
    return t;
  };
  // The food search (#909): a sheet over the chat. A log lands in today's diary, so the thread is
  // re-read when the sheet closes; "Ask in Chat" hands her words to the composer and sends them.
  const openSearch = async (): Promise<void> => {
    const day = await api<DayResponse>("/diary/day").catch(() => null);
    let landed = false;
    const sheet = foodSearchSheet({
      lang,
      left: day === null ? null : day.calories.left,
      // Live only when a plain text turn could start now. Her draft (words or photos) is never
      // taken along or written over: beside one, the question goes on its own.
      canTell: () => !lockedSend(),
      onTell: (q) => {
        if (words.value.trim() !== "" || attached.length > 0) { sendText(q); return; }
        words.value = q;
        arm();
        comp.form.requestSubmit();
      },
      onNumbers: (q) => { sheet.remove(); if (landed) void draw(); void openNumbers(q); },
      onLogged: () => { landed = true; },
      onClose: () => { sheet.remove(); if (landed) void draw(); },
    });
    wrap.append(sheet);
  };
  // Typed numbers (#2088): the Numbers tile, and the search sheet's "Enter numbers" row.
  const openNumbers = async (name: string | undefined): Promise<void> => {
    const day = await api<DayResponse>("/diary/day").catch(() => null);
    const sheet = numbersSheet({
      lang,
      left: day === null ? null : day.calories.left,
      ...(name !== undefined && name !== "" ? { name } : {}),
      onLogged: () => { void draw(); },
      onClose: () => sheet.remove(),
    });
    wrap.append(sheet);
  };
  logBtn.addEventListener("click", () => {
    if (veil !== null) { closeLog(); return; }
    veil = el("div", "cp-veil");
    const menu = el("div", "cp-wgrid");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", shellCopyFor(lang).logMeal);
    const row = el("div", "cp-wrow");
    row.append(
      tile("camera", shellCopyFor(lang).plusPhoto, () => picker.click()),
      tile("search", foodSearchCopyFor(lang).plusSearch, () => { void openSearch(); }),
      tile("keyboard", shellCopyFor(lang).plusText, () => words.focus()),
      tile("numbers", numbersCopyFor(lang).plusNumbers, () => { void openNumbers(undefined); }),
    );

    menu.append(row, el("p", "cp-hint", COPY.plusHint));
    veil.append(menu);
    veil.addEventListener("click", (e) => { if (e.target === veil || e.target === menu) closeLog(); });
    wrap.append(veil);
    logFace(true);
    row.querySelector<HTMLElement>("button")?.focus();
  });
  clear(frame.bar);
  frame.bar.append(logBtn);
  // The calendar at the bar's right, as on Home: a picked day opens Home on it.
  if (me !== null) {
    const cal = dayPickerButton({
      label: homeCopyFor(lang).pickDay,
      value: () => localDate(me.timezone), max: () => localDate(me.timezone),
      onPick: (d) => { location.hash = `#/?d=${encodeURIComponent(d)}`; },
    });
    frame.bar.append(cal.button, cal.input);
  }
  // One h1 per page, and the boards draw no centred title on web — clipped, for the landmark.
  wrap.append(el("h1", "visually-hidden", shellCopyFor(lang).navChat), thread, notice, comp.form);
  // What the turn that was out said, if it answered after its own screen was gone.
  const carried = takeCarried();
  if (carried !== null) tell(carried === kept() ? keptNotice(uid) : carried);
  return wrap;
}
