// Chat — Calodex's thread and the shared composer (`#/chat`, W7 #94).
//
// A messenger's thread: her bubbles at the right edge, the coach's at the left, no face and no name;
// the time (and on hers the ticks) inside; a meal in her own bubble, the photos first; a proposal as `Logging to today — look right?` with `Log it`/`No`; a coach answer's macro bar
// when the server sends `focus`; and the kept turns on their own bubbles. The values are
// `shared/ui/chat.ts`'s, the motion `chat-motion.ts`'s. The turn machinery is `shell.ts`'s — this file is the drawing.

import { MAX_UPLOAD_BYTES, PHOTO_KEEP_MAX_EDGE, PHOTO_KEEP_QUALITY } from "../../shared/contract.ts";
import { shellCopyFor } from "../../shared/app/shell-copy.ts";
import { mealCopyFor } from "../../shared/app/meal-copy.ts";
import { updateCopyFor } from "../../shared/app/update-copy.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { localDate } from "../../shared/dates.ts";
import { moveDelivery, tickOfLine, type Delivery, type Tick } from "../../shared/ticks.ts";
import { arrive, atPointer, dismissable, fly, onMenu, onSwipe, placeMenu, pop, popTick, rowTops, slide, stagger, tickEl, toEnd, turnAway } from "../chat-motion.ts";
import { confirmDelete } from "../panel.ts";
import * as analytics from "../analytics.ts";
import { proposalLead } from "../../shared/app/proposal-lead.ts";
import { queuedTurnAt } from "../../shared/outbox.ts";
import { NO_PIN, movePin, type Pin, type PinMove } from "../../shared/chat-pin.ts";
import { keepsALine } from "../../shared/results.ts";
import { sortPicked } from "../attach.ts";
import { orderThread } from "../../shared/thread-order.ts";
import { fromHistory, proposalLive, threadRows } from "../../shared/thread-rows.ts";
import { logCopyFor } from "../../shared/app/log-copy.ts";
import { foodSearchCopyFor } from "../../shared/app/food-search-copy.ts";
import { foodSearchSheet } from "./food-search.ts";
import { numbersSheet } from "./numbers.ts";
import { numbersCopyFor } from "../../shared/app/numbers-copy.ts";
import { STARTER_ICONS, chatScreenCopyFor, coachRowIcon, starterRows } from "../../shared/app/chat-copy.ts";
import { countText, dayLabel, spellUnit, wholeNumbers, kcalNumbers, UNIT_KCAL, LANG_TAG } from "../../shared/lang.ts";
import type { IconName } from "../../shared/ui/icons.ts";
import type { CoachFocus, MealProposed, MealRecord } from "@eait/shared";
import type {
  DayResponse,
  AttachPhotosResponse, MessageResponse, PendingMealsResponse, PhotoLast, ProfileResponse,
} from "@eait/shared/contract";
import { ApiError, Unauthenticated, api, apiBlob } from "../api.ts";
import { fillCopy as fill } from "../copy.ts";
import { blobSrc, ctaEl, eaitIconEl, gramMacsEl, optionRowEl, verdictListEl } from "../kit.ts";
import { failureOf, liveSend, noAnswer, outbox } from "../outbox.ts";
import { chatDraftPlace, chatDrafts } from "../draft-keep.ts";
import { appliedAt, shrinkPhotos } from "../photo.ts";
import { dropsInto, updateFor } from "../queue.ts";
import {
  COPY, MEAL, MESSAGE, albumEl, cachedProfile, dayPickerButton, PENDING, Said, clear, composerRow, el, flush,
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
/** A reader up in older lines: where the thread stood, and the rows that were there when she left the end. */
let readerUp: { top: number; seen: Set<string> } | null = null;

/** Words of one side stand together when they came within this. */
const GROUP_MS = 5 * 60_000;
/** Further than this from the foot is "reading above". */
const AWAY_PX = 48;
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
  // `#/chat?focus=<mealId>` — the meal-edit entry W5's logged card and W6's "…" both take: the
  // meal is pinned over the field, as "Correct" pins it from the thread, and the next send carries
  // `focusMealId` so the turn is a correction, not a new meal.
  const focusId = new URLSearchParams(location.hash.split("?")[1] ?? "").get("focus");
  const opened = focusId === null || me === null ? null
    : (await findMeal(focusId, me.timezone).catch(() => null))?.meal ?? null;
  /** What stands over the field. Only `setPin` writes it. */
  let pin: Pin = opened === null ? NO_PIN : movePin(NO_PIN, { to: "correct", meal: opened });
  const focusMeal = (): MealRecord | null => pin.state === "correct" ? pin.meal : null;
  // Where this composer sends is where its unfinished state belongs: plain chat, or this one meal.
  // An unfound focus falls back to plain exactly as the send below does.
  let draftPlace = chatDraftPlace(focusMeal()?.id ?? null);
  const thread = el("div", "thread-holder");
  // Announced, not only shown: a refusal only the sighted can see is silence to everybody else.
  const notice = el("p", "");
  notice.setAttribute("role", "alert");
  notice.hidden = true;
  const tell = (words: string | null, quiet = false): void => {
    // A waiting turn says so inside its own bubble, and red is for a message that failed.
    const silent = quiet || (words !== null && (words === kept() || words === keptNotice(uid)));
    notice.textContent = words ?? "";
    notice.hidden = words === null;
    notice.classList.toggle("notice", words !== null);
    notice.classList.toggle("visually-hidden", words !== null && silent);
  };
  // A refusal's words live INSIDE her held bubble (`chat-held`), so a second visible line of them
  // would say it twice. It is still SAID — the same words to the alert, out loud, not drawn again.
  const announce = (words: string): void => tell(words, true);




  /** The line this screen is sending, drawn before the server has it. */
  let busy: { key: string; photo: boolean; done: boolean; rows: HTMLElement[] } | null = null;
  /** Photos already read for this screen, so a redraw does not blink them. */
  const photos = new Map<string, Promise<string>>();
  const photoSrc = (mealId: string, n: number): Promise<string> => {
    const key = `${mealId}/${n}`;
    let read = photos.get(key);
    if (read === undefined) {
      read = apiBlob(`/meals/${encodeURIComponent(mealId)}/photos/${n}`).then(blobSrc);
      read.catch(() => photos.delete(key));
      photos.set(key, read);
    }
    return read;
  };
  /** What a send left on screen, by meal. Every redraw takes the frame as it is, so it never blinks,
      and the row's key, so it stays that row and is not drawn in as a new one. */
  const sentFrames = new Map<string, { key: string; frame: Element }>();
  /** Moves each kept frame into the bubble drawn for it. Only once the rows on screen are measured:
      the frame comes out of the bubble that is still there. */
  const takeSent = (list: HTMLElement): void => {
    for (const li of list.querySelectorAll<HTMLElement>(":scope > li.me.pic[data-meal]")) {
      const sent = sentFrames.get(li.dataset.meal!);
      if (sent === undefined) continue;
      li.dataset.key = sent.key;
      li.querySelector(":scope > .hero, :scope > .album")?.replaceWith(sent.frame);
    }
  };
  /** Each picture in it gives way to the stored one once that has decoded; one that fails stays. */
  const keepSent = (mealId: string, key: string, frame: Element): void => {
    sentFrames.set(mealId, { key, frame });
    frame.querySelectorAll<HTMLImageElement>("img").forEach((shown, n) => {
      void photoSrc(mealId, n).then(async (src) => {
        const img = el("img", "") as HTMLImageElement;
        img.alt = "";
        img.src = src;
        await img.decode();
        shown.replaceWith(img);
      }).catch(() => {});
    });
  };
  let postPayTimer: ReturnType<typeof setTimeout> | null = null;

  // The composer's state is LIVE, not a draw-time snapshot (#4336): the mic reads both through
  // getters, so a job landing or the focus changing cannot leave it open in a locked box.
  // The lock is the iOS filter (chat.tsx): only a job still READING or WAITING owns the box —
  // a failed, refused or answered one is over, and the composer answers again (v-rv1106).
  const mealUpdating = (): boolean => {
    const meal = focusMeal();
    if (meal === null) return false;
    const job = updateFor(meal.id);
    return job !== undefined && (job.state === "reading" || job.state === "waiting");
  };
  // ONE lock expression for the composer: a focused meal still reading, or this composer's own
  // turn still out. draw() and arm() both assign it, and the mic reads the same answer.
  const lockedSend = (): boolean => mealUpdating() || outstandingTurn() !== null;
  const composerPlaceholder = (): string => mealUpdating() ? updateCopyFor(lang).mealUpdating
    : pin.state === "correct" ? mealCopyFor(lang).composeHint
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
    // A turn the thread already holds is drawn from the thread alone: a reload can land between the
    // server storing the line and this page dropping its copy, which the next drain does.
    const storedSends = new Set(entries.flatMap((e) => e.role === "user" && e.kind === "text" && e.clientId !== null ? [e.clientId] : []));
    const keptLines = uid === null ? [] : outbox.entries.filter((e) => e.userId === uid && !liveSend(e.id) && (e.held !== undefined || !storedSends.has(e.id)));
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
    // the proposal it made, the refusal or failure it met — and Calodex's lines are his bubbles. This
    // loop decides what each bubble holds; `group` then marks who stands with whom.
    let lastMe: HTMLElement | null = null;
    // The newest line that proposed a meal: the only one whose proposal can have timed out
    // unanswered rather than been retired by a newer one (the phone's `lastTyped`, #282).
    const lastProposing = entries.findLastIndex((e) => e.role === "user" && e.kind === "text" && e.pendingId !== null);
    // The rows are the phone's own (`threadRows`): her bubble and what became of it, or a line of his.
    const stored = new Map(entries.map((e) => [e.id, e]));
    // One rule for a typed meal: its offer, and the card it was logged as, stand under the line that
    // carries their `pendingId`, whatever came in between. A later update keeps its own place.
    const askedBy = new Map(entries.flatMap((e) => e.role === "user" && e.kind === "text" && e.pendingId !== null ? [[e.pendingId, e.id] as const] : []));
    const cards = new Map(entries.flatMap((e) => e.role === "assistant" && e.kind === "meal" && e.event === "logged" && e.mealId !== null ? [[e.mealId, e] as const] : []));
    const lines = new Map<string, HTMLElement>();
    /** The bubbles with a menu of their own; a failed one has only the red "!". */
    const menus: { li: HTMLElement; actions: Actions }[] = [];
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
      const add = (li: HTMLElement) => {
        // Her line keeps the key it was sent under, so the bubble on screen is the one that stays.
        li.dataset.key = entry.role === "user" && entry.kind === "text" && entry.clientId !== null ? `c:${entry.clientId}` : entry.id;
        bubbles.push({ id: entry.id, at: Date.parse(entry.ts), mine: entry.role === "user" || entry.kind === "meal", li });
      };
      if (entry.role === "user") {
        const next = row.kind === "me" && row.outcome !== null ? stored.get(row.outcome.id) : undefined;
        const li = el("li", `me${entry.kind === "photo" ? " pic" : ""}`);
        // The meal her send logged rides IN her bubble, its time the bubble's time.
        const adjacent = next?.role === "assistant" && next.kind === "meal" && (next.mealId === null || !askedBy.has(next.mealId) || cards.get(next.mealId) !== next) ? next : null;
        const own = entry.kind === "text" && entry.pendingId !== null && askedBy.get(entry.pendingId) === entry.id ? cards.get(entry.pendingId) : undefined;
        const meal = own ?? adjacent;
        // A card written later does not move the bubble's time.
        const at = meal !== null && meal === next ? meal : entry;
        if (entry.kind === "photo") {
          if (entry.mealId !== null) li.dataset.meal = entry.mealId;
          li.append(photoFrame(entry.mealId, meal?.meal?.photos ?? 1));
          if (entry.text !== null) li.append(el("p", "cap", entry.text));
        } else {
          li.dataset.line = entry.id;
          if (entry.quote !== undefined) li.append(quoteEl(entry.quote.role, entry.quote.text, entry.quote.lineId));
          li.append(el("p", "said", entry.text));
        }
        if (meal !== null) {
          li.classList.add("mealb");
          if (meal.meal !== null) { li.append(mealCard(meal.meal, entry.kind === "photo")); menus.push({ li, actions: mealActions(meal.meal) }); }
          else li.append(el("p", "dl m", mealLine(null)));
        } else if (entry.kind === "text") {
          menus.push({ li, actions: ownActions(entry.id, entry.text, entry.editable === true, entry.quote?.lineId) });
        }
        // "No" on her proposal (`chat-proposal-no`): his scripted "Dropped it." is HER bubble's
        // refused "Not logged" — her words stay, the results went, nothing reached the diary.
        if (row.kind === "me" && row.state === "refused") {
          li.classList.add("refused");
          const dl = el("div", "dl");
          dl.append(el("i", "ico i-alert-circle"), copy().phone.notLogged);
          li.append(dl);
        }
        const ts = stamp(timeFmt(new Date(at.ts), meal?.meal?.logged_zone));
        // The red "!" stands where the ticks were.
        const sentTick = (): void => { ts.append(tickMark(tickOfLine(entry.kind === "text" ? entry : {}))); };
        // Its proposal is gone with nothing answering it (no card, no reply, not held): it timed
        // out, and after a reload that is all the page can know. Her failed send, as on the phone:
        // the red ! and Resend; the line is stored, so the ! offers Resend alone.
        const offer = entry.kind === "text" && meal === null ? offered(entry.pendingId) : undefined;
        if (offer !== undefined) {
          placed.add(offer.pendingId);
          li.classList.add("mealb");
          sentTick();
          li.append(offerCard(offer), ts);
        } else if (entry === entries[lastProposing] && entry.id !== offerUnread && entry.kind === "text" && entry.pendingId !== held?.pendingId
          && next === undefined
          && !entries.some((e) => e.role === "assistant" && e.kind === "meal" && e.mealId === entry.pendingId)) {
          const { id, text, quote } = entry;
          li.classList.add("failed");
          li.append(ts, aimed(li, failBadge(id, () => sendText(text, true, quote?.lineId), () => deleteLine(id))));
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
                ...(line.quote ? { replyToLineId: line.quote.lineId } : {}),
              });
            }
            void flush();
          }, false);
          li.classList.add("failed");
          li.append(ts, aimed(li, failBadge(entry.id, resend, () => deleteLine(line.id))));
        } else {
          sentTick();
          li.append(ts);
        }
        // No action row on a thread line (#173): an edit is the meal detail's Correct, a delete its
        // ⋯ menu's.
        add(li);
        if (entry.kind === "text" && entry.pendingId !== null) lines.set(entry.pendingId, li);
        lastMe = li;
      } else if (entry.kind === "meal") {
        if (entry.mealId !== null && askedBy.has(entry.mealId) && cards.get(entry.mealId) === entry) continue;
        // A card with no line of hers above is still hers.
        const li = el("li", "me mealb");
        if (entry.meal !== null) { li.append(mealCard(entry.meal)); menus.push({ li, actions: mealActions(entry.meal) }); }
        else li.append(el("p", "dl m", mealLine(null)));
        const ts = stamp(timeFmt(new Date(entry.ts), entry.meal?.logged_zone));
        ts.append(tickMark("delivered"));
        li.append(ts);
        add(li);
        lastMe = li;
      } else {
        // An assistant line — the coach's, or the app's own (`states-offline`'s stored line) — is a
        // bubble on his side either way, the time inside it.
        const li = el("li", "them");
        const live = liveAnswer !== null && entry.speaker === "gabie" && entry.text === liveAnswer.text
          && entry === entries.findLast((e) => e.role === "assistant" && e.kind === "text") ? liveAnswer : null;
        li.append(sayBlock((col) => {
          // The live answer's bar leads the words when the server sent `focus`.
          if (live !== null && live.focus !== null) col.append(focusBar(live.focus));
          col.append(el("p", "say-p", entry.text), stamp(timeFmt(new Date(entry.ts))));
        }));
        li.dataset.line = entry.id;
        menus.push({ li, actions: replyActions(entry.id, "assistant", entry.text) });
        add(li);
      }
    }

    // Standalone cards and suggestions belong to the end of the stored conversation.
    const addReply = (id: string, li: HTMLElement) =>
      bubbles.push({ id, at: bubbles.at(-1)?.at ?? -Infinity, mine: false, li });
    // The proposal a live turn is holding is HER bubble too: under the words that made it, or on
    // its own when those words are not on this page.
    const lastLine = entries.at(-1);
    // The words that made the offer; a turn whose line is not on this page has the newest of hers.
    const asked = held === null ? undefined : lines.get(held.pendingId)
      ?? (lastMe !== null && lastLine?.role === "user" && lastLine.kind === "text" ? lastMe : undefined);
    const askedWords = asked?.querySelector(":scope > .said")?.textContent;
    if (held !== null && heldTimedOut && asked !== undefined && askedWords !== undefined && askedWords !== null) {
      // Past its clock the offer is a failed send, never a card under a dead question: her words,
      // the red ! and Resend (`states-not-sent`), the same turn as the phone's.
      const words = askedWords;
      const line = asked.dataset.line;
      const quoted = entries.flatMap((e) => (e.id === line && e.role === "user" && e.kind === "text" && e.quote ? [e.quote.lineId] : []))[0];
      const resend = (): void => { if (lockedSend()) return; setHeldProposal(null); sendText(words, true, quoted); };
      const drop = (): void => { setHeldProposal(null); if (line === undefined) void draw(); else deleteLine(line); };
      asked.classList.add("failed");
      asked.querySelector(".tick")?.remove();
      asked.append(aimed(asked, failBadge(held.pendingId, resend, drop)));
    } else if (held !== null) {
      const card = proposalCard(held, turn, {
        lead: offerLead(held.date), accept: copy().proposalAccept, decline: copy().proposalDecline,
        ...(heldTimedOut ? { expired: copy().expired } : {}),
      });
      if (asked !== undefined) {
        asked.classList.add("mealb");
        asked.querySelector(":scope > .ts")?.before(card);
      } else {
        const li = el("li", "me mealb");
        li.dataset.key = `prop:${held.pendingId}`;
        const ts = stamp(timeFmt(new Date()));
        ts.append(tickMark("delivered"));
        li.append(card, ts);
        addReply(held.pendingId, li);
      }
    }

    // An offer whose words are not on this page stands on its own, as the live one does.
    for (const p of heldOffers) {
      if (placed.has(p.pendingId) || entries.some((e) => e.role === "user" && e.kind === "text" && e.pendingId === p.pendingId)) continue;
      const li = el("li", "me mealb");
      li.dataset.key = `prop:${p.pendingId}`;
      const ts = stamp(timeFmt(new Date()));
      ts.append(tickMark("delivered"));
      li.append(offerCard(p), ts);
      addReply(p.pendingId, li);
    }

    // The live answer's suggestion rows — the option card, under the line they follow.
    const lastEntry = entries.at(-1);
    if (liveAnswer !== null && liveAnswer.suggestions.length > 0 &&
        lastEntry !== undefined && lastEntry.kind === "text" && lastEntry.role === "assistant" &&
        lastEntry.speaker === "gabie" && lastEntry.text === liveAnswer.text) {
      const li = el("li", "them sug");
      li.dataset.key = "sug";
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
      li.dataset.key = `c:${e.id}`;
      const quoted = e.replyToLineId === undefined ? undefined : stored.get(e.replyToLineId);
      if (quoted !== undefined && quoted.kind === "text") li.prepend(quoteEl(quoted.role, quoted.text, quoted.id));
      if (li.classList.contains("failed")) {
        const badge = li.querySelector<HTMLElement>(":scope > .bangw");
        if (badge !== null) aimed(li, badge);
      }
      const at = queuedTurnAt(e);
      return { rows: [{ id: e.id, at, mine: true, li }], at, sending: e.held === undefined };
    });
    for (const bubble of orderThread(bubbles, local, {
      id: (b) => b.id, at: (b) => b.at, mine: (b) => b.mine,
    })) {
      if (Number.isFinite(bubble.at)) bubble.li.dataset.at = String(bubble.at);
      list.append(bubble.li);
    }

    // The FIRST OPEN (`chat-empty`): the coach's greeting and the three starters, only while the stored
    // thread holds nothing — the greeting's say is a line of his too, first AND newest then.
    if (entries.length === 0 && keptLines.length === 0) {
      const hi = el("li", "them");
      hi.dataset.key = "greeting";
      hi.append(sayBlock((col) => col.append(el("p", "d say-hi", copy().greeting), stamp(timeFmt(new Date())))));
      const card = el("li", "them opts");
      card.dataset.key = "starters";
      card.append(optCard(
        starterRows(me?.profile ?? { barriers: null, situations: null, goal: null }, lang)
          .map((s) => ({ icon: STARTER_ICONS[s.key], text: s.text })),
        sendText,
      ));
      list.append(hi, card);
    }

    for (const { li, actions } of menus) if (!li.classList.contains("failed")) wireActions(li, actions);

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
    // The line on its way stays on screen until the thread gives it back.
    if (busy !== null) {
      const stored = entries.some((e) => e.role === "user" && e.kind === "text" && e.clientId !== null && `c:${e.clientId}` === busy!.key);
      // A stored photo names no send: the newest one is the one this screen just made.
      const picture = busy.photo && busy.done ? [...list.querySelectorAll<HTMLElement>(":scope > li.me.pic")].at(-1) : undefined;
      if (picture !== undefined) {
        picture.dataset.key = busy.key;
        const media = ":scope > .hero, :scope > .album";
        const sent = busy.rows[0]!.querySelector(media);
        const mealId = picture.dataset.meal;
        if (sent !== null && mealId !== undefined) {
          keepSent(mealId, busy.key, sent);
        }
      }
      if (stored || busy.done || keptLines.some((e) => `c:${e.id}` === busy!.key)) busy = null;
      else list.append(...busy.rows);
    }
    group(list);

    const old = thread.querySelector<HTMLElement>(":scope > .thread");
    const tops = rowTops(old);
    const had = new Map([...old?.querySelectorAll<HTMLElement>(":scope > li[data-key]") ?? []]
      .map((li) => [li.dataset.key!, { card: li.querySelector(".card") !== null, tick: li.querySelector<SVGElement>(".tick")?.dataset.tick }]));
    takeSent(list);
    const count = el("b", "n");
    const jump = el("button", "jump") as HTMLButtonElement;
    jump.type = "button";
    jump.setAttribute("aria-label", copy().newest);
    jump.append(el("i", "ico i-chevron-down"), count);
    const bottom = (): void => toEnd(list);
    const news = (): string[] => [...list.querySelectorAll<HTMLElement>(":scope > li.them[data-key]:not(.opts, .sug)")].map((li) => li.dataset.key!);
    const arrow = (): void => {
      jump.hidden = readerUp === null;
      const unseen = readerUp === null ? 0 : news().filter((key) => !readerUp!.seen.has(key)).length;
      count.textContent = String(unseen);
      count.hidden = unseen === 0;
    };
    // A redraw gives the focus back to the bubble that had it: a menu or a dialog returns there.
    const focused = old?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    clear(thread).append(list, jump);
    if (focused !== undefined) list.querySelector<HTMLElement>(`:scope > li[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    arrow();
    let lastTop = 0;
    jump.addEventListener("click", () => { readerUp = null; bottom(); arrow(); });
    list.addEventListener("scroll", () => {
      if (!list.isConnected) return;
      const top = list.scrollTop;
      if (list.scrollHeight - top - list.clientHeight <= AWAY_PX) readerUp = null;
      else if (readerUp !== null) readerUp.top = top;
      // Only going up lets go of the end: a row still on its way also leaves the thread "not at the end".
      else if (top < lastTop && !list.getAnimations({ subtree: true }).some((a) => a.constructor === Animation)) readerUp = { top, seen: new Set(news()) };
      lastTop = top;
      arrow();
    });
    // A taller field or a keyboard shrinks the thread: a reader at the end stays there.
    new ResizeObserver(() => { if (readerUp === null) bottom(); }).observe(list);
    const attached = (fn: () => void, tries = 30): void => {
      if (list.isConnected) fn(); else if (tries > 0) requestAnimationFrame(() => attached(fn, tries - 1));
    };
    const settle = (): void => {
      if (readerUp === null) bottom(); else list.scrollTop = readerUp.top;
      lastTop = list.scrollTop;
      // A thread that just opened is simply there; only what changes on screen moves.
      if (old === null) return;
      for (const li of list.querySelectorAll<HTMLElement>(":scope > li[data-key]")) {
        const key = li.dataset.key!;
        const from = tops.get(key);
        if (from === undefined) { arrive(li); continue; }
        slide(li, from);
        const was = had.get(key);
        const card = li.querySelector(".card");
        if (was?.card === false && card !== null) stagger(card);
        const tick = li.querySelector<SVGElement>(".tick");
        if (tick !== null && was?.tick !== undefined && was.tick !== tick.dataset.tick) popTick(tick);
      }
    };
    // The first draw is not in the document yet; a redraw is, and moves in the same frame.
    if (list.isConnected) settle(); else attached(settle);
    list.addEventListener("load", (ev) => {
      if ((ev.target as HTMLElement).tagName === "IMG" && readerUp === null) bottom();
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

  /** The coach's bubble: no face and no name line. `body` fills it. */
  const sayBlock = (body: (col: HTMLElement) => void): HTMLElement => {
    const say = el("div", "say");
    const col = el("div", "bub");
    body(col);
    say.append(col);
    return say;
  };

  const stamp = (time: string): HTMLElement => el("div", "ts", time);
  const tickWords = (state: Tick): string =>
    state === "sent" ? copy().tickSent : state === "delivered" ? copy().tickDelivered : copy().waitingToSend;
  /** A failed line has no tick here: the red "!" stands in its place. */
  const tickMark = (state: Tick): Node =>
    state === "failed" ? document.createTextNode("") : tickEl(state, tickWords(state));

  /** Dates above the first line of each day, then who stands with whom: the corners and the tails. */
  const group = (list: HTMLElement): void => {
    const zone = me?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = localDate(zone);
    let day = "";
    let prev: HTMLElement | null = null;
    for (const li of [...list.querySelectorAll<HTMLElement>(":scope > li")]) {
      const at = li.dataset.at === undefined ? null : Number(li.dataset.at);
      if (at !== null) {
        const date = localDate(zone, new Date(at));
        if (date !== day) {
          day = date;
          const word = dayLabel(lang, date, today);
          const pill = el("li", "day", word.charAt(0).toLocaleUpperCase(LANG_TAG[lang]) + word.slice(1));
          pill.dataset.key = `day:${date}`;
          li.before(pill);
          prev = null;
        }
      }
      if (li.matches(".opts, .sug")) continue;
      const words = (row: HTMLElement): boolean => !row.matches(".mealb, .pic, .failed, .refused");
      if (prev !== null && words(li) && words(prev) && li.classList.contains("me") === prev.classList.contains("me")
        && (at === null || prev.dataset.at === undefined || at - Number(prev.dataset.at) < GROUP_MS)) {
        li.classList.add("grouped");
        prev.classList.add("joined");
        prev.classList.remove("tail");
      }
      li.classList.add("tail");
      prev = li;
    }
  };

  /** The photos a meal was sent with, in one frame. */
  const photoFrame = (mealId: string | null, count: number): HTMLElement => {
    if (mealId !== null && count > 1) return albumEl(Array.from({ length: count }, (_, i) => photoSrc(mealId, i)));
    const hero = el("div", "hero");
    if (mealId !== null) {
      void photoSrc(mealId, 0).then((src) => {
        const img = el("img", "") as HTMLImageElement;
        img.alt = "";
        img.src = src;
        hero.prepend(img);
      }).catch(() => { /* a photo that won't read draws the frame's own paper */ });
    }
    return hero;
  };

  /** A failed line's menu opens where it was asked for: on the "!", or on a right click of the bubble. */
  const aimed = (li: HTMLElement, badge: HTMLElement): HTMLElement => {
    const bang = badge.querySelector<HTMLButtonElement>(".bang")!;
    const menu = badge.querySelector<HTMLElement>(".failmenu")!;
    const cancel = ctaEl({ text: COPY.cancel, kind: "s" }) as HTMLButtonElement;
    cancel.classList.add("cancel");
    cancel.addEventListener("click", () => menu.hidePopover());
    menu.append(cancel);
    dismissable(menu);
    bang.addEventListener("click", (e) => {
      const { right, bottom } = bang.getBoundingClientRect();
      // A key press carries no pointer: the menu stands by the "!" itself.
      requestAnimationFrame(() => { if (menu.matches(":popover-open")) placeMenu(menu, e.clientX || right, e.clientY || bottom); });
    });
    onMenu(li, (x, y) => {
      if (bang.disabled) return;
      menu.showPopover();
      placeMenu(menu, x, y);
    });
    return badge;
  };

  /** The meal goes with its line and its numbers; asked first. */
  const askDelete = (mealId: string): void => {
    const mc = mealCopyFor(lang);
    confirmDelete({ title: mc.deleteTitle, body: mc.deleteBody, keep: mc.cancelCta, go: mc.deleteCta }, () => turn(async () => {
      await api(MEAL(mealId), { method: "DELETE" });
      analytics.capture("meal_deleted", { result: "deleted" });
      if (focusMeal()?.id === mealId) await setPin({ to: "none" });
    }, true));
  };
  const deleteLine = (id: string): void => turn(async () => {
    await api(MESSAGE(id), { method: "DELETE" });
    if ((pin.state === "reply" || pin.state === "edit") && pin.lineId === id) await setPin({ to: "none" });
  }, false);
  const askDeleteLine = (id: string): void => {
    const words = copy().phone;
    confirmDelete({ title: words.deleteLineQ, body: words.deleteLineNote, keep: words.cancel, go: words.remove }, () => deleteLine(id));
  };

  type Item = { label: string; go: () => void; bad?: boolean };
  /** What a bubble offers: its menu, and what a swipe or the arrow beside it does. */
  type Actions = { menu: () => Item[]; quick: { label: string; go: () => void } };
  const who = (role: "user" | "assistant"): string => role === "user" ? copy().quoteYou : coachName() ?? "Calodex";

  const replyActions = (lineId: string, role: "user" | "assistant", text: string): Actions => {
    const quick = { label: copy().reply, go: () => { void setPin({ to: "reply", lineId, role, text }); words.focus(); } };
    return { quick, menu: () => [quick] };
  };
  /** Her own words. `editable`: nothing was made of them, so they may be typed again. */
  const ownActions = (lineId: string, text: string, editable: boolean, quoted?: string): Actions => {
    const reply = replyActions(lineId, "user", text);
    return {
      quick: reply.quick,
      menu: () => [reply.quick, ...(outstandingTurn() !== null ? [] : [
        ...(editable ? [{ label: mealCopyFor(lang).phoneEdit, go: () => { void setPin({ to: "edit", lineId, text, draft: words.value, ...(quoted !== undefined ? { quoted } : {}) }); words.focus(); } }] : []),
        { label: copy().phone.delete, bad: true, go: () => askDeleteLine(lineId) },
      ])],
    };
  };
  /** A logged meal: Correct is the reply to a meal. */
  const mealActions = (meal: MealRecord): Actions => {
    const quick = { label: mealCopyFor(lang).phoneCorrect, go: () => { void setPin({ to: "correct", meal }); words.focus(); } };
    return {
      quick,
      menu: () => [quick, ...(outstandingTurn() !== null ? [] : [{ label: copy().phone.delete, bad: true, go: () => askDelete(meal.id) }])],
    };
  };

  const openMenu = (items: Item[], x: number, y: number): void => {
    const menu = el("div", "failmenu");
    dismissable(menu);
    menu.setAttribute("role", "menu");
    for (const it of [...items, { label: COPY.cancel, go: () => {} }]) {
      const b = ctaEl({ text: it.label, kind: "s" }) as HTMLButtonElement;
      if ("bad" in it && it.bad === true) b.classList.add("bad");
      if (it.label === COPY.cancel) b.classList.add("cancel");
      b.setAttribute("role", "menuitem");
      b.addEventListener("click", () => { menu.hidePopover(); it.go(); });
      menu.append(b);
    }
    menu.addEventListener("toggle", (e) => { if ((e as ToggleEvent).newState === "closed") menu.remove(); });
    wrap.append(menu);
    menu.showPopover();
    placeMenu(menu, x, y);
  };

  const wireActions = (li: HTMLElement, actions: Actions): void => {
    li.tabIndex = 0;
    onMenu(li, (x, y) => openMenu(actions.menu(), x, y));
    li.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.target !== li) return;
      e.preventDefault();
      const box = li.getBoundingClientRect();
      openMenu(actions.menu(), box.left + 12, box.top + 12);
    });
    onSwipe(li, actions.quick.go);
    // A mouse over a bubble: the arrow stands beside it until the pointer leaves the line.
    li.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse" || !atPointer() || li.querySelector(".quick") !== null) return;
      const arrow = el("button", "quick") as HTMLButtonElement;
      arrow.type = "button";
      arrow.tabIndex = -1; // the keyboard has the menu
      arrow.setAttribute("aria-label", actions.quick.label);
      arrow.append(el("i", "ico i-reply"));
      arrow.addEventListener("click", () => { arrow.remove(); actions.quick.go(); });
      (li.querySelector(":scope > .say > .bub") ?? li).append(arrow);
    });
    li.addEventListener("pointerleave", () => li.querySelector(".quick")?.remove());
  };

  /** The quoted line inside a bubble; a tap goes to it, when it is on the page. */
  const quoteEl = (role: "user" | "assistant", text: string, lineId: string): HTMLElement => {
    const quote = el("button", "quote") as HTMLButtonElement;
    quote.type = "button";
    quote.append(el("b", "", who(role)), el("span", "", text));
    quote.addEventListener("click", () => {
      const target = wrap.querySelector<HTMLElement>(`.thread > li[data-line="${CSS.escape(lineId)}"]`);
      if (target === null) return;
      target.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      target.classList.remove("found");
      void target.offsetWidth;
      target.classList.add("found");
    });
    return quote;
  };

  /** A meal's thread card (`chat.html`): name, kcal at d22, the gram chips, the verdict dots. */
  const mealCard = (meal: MealRecord, named = true): HTMLElement => {
    const card = el("div", "card");
    const head = el("div", "row between");
    // A typed meal's bubble already says it in her words; the name is drawn under a photo only.
    head.append(el("b", "", named ? names(meal.items) : ""));
    const num = el("span", "num");
    num.append(el("b", "d d22", kcalNumbers(lang)(meal.kcal)), el("span", "m t12", `${UNIT_KCAL[lang]}`));
    head.append(num);
    card.append(head);
    // The chips' figures come from the kit's `gramChips` — "34g" spelled by the kit's own unit
    // table, not a retyped template here.
    const grams = gramMacsEl({ protein: meal.protein_g, carbs: meal.carbs_g, fat: meal.fat_g });
    const macs = el("div", "pl-macs");
    macs.append(grams);
    card.append(macs);
    if (meal.label) card.append(el("div", "muted", COPY.labelRead));
    // The dots' words are the payload's own `verdictLabels` — this bundle holds no catalog (#145).
    const vs = verdictListEl((meal.verdictLabels ?? []).map((v) => ({ tone: v.tone, words: v.label })));
    if (vs !== null) card.append(vs);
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

  /** A starter or a suggestion is just the words — the same send the composer performs. */
  const sendText = (text: string, retry = false, replyToLineId?: string): void => {
    if (mealUpdating()) return;
    const meal = focusMeal();
    turn(async () => {
      const saved = await sendHers({
        id: crypto.randomUUID(), userId: uid ?? "", kind: "text", text, photos: [],
        capturedAt: new Date().toISOString(),
        ...(meal !== null ? { focusMealId: meal.id } : {}),
        ...(replyToLineId !== undefined ? { replyToLineId } : {}),
      }, retry);
      return saved;
    }, false);
  };

  /** HER line is in the thread from the press: out of the field, a clock, one tick once the request is
      out, two once the server has it. Words then wait under the coach's three dots; a photo's dots
      stand where its figures will. The draw that follows takes it over. */
  const showBusy = (entry: Parameters<typeof sendOrKeep>[0]): { sent: () => void; delivered: () => void; done: () => void; remove: () => void } => {
    const list = wrap.querySelector<HTMLElement>(".thread");
    const key = `c:${entry.id}`;
    const dots = (): HTMLElement => {
      const node = el("div", "dots");
      node.setAttribute("aria-label", fill(copy().phone.typing, { coach: coachName() ?? "Calodex" }));
      node.append(el("i", ""), el("i", ""), el("i", ""));
      return node;
    };
    const photo = entry.kind === "photo";
    const mine = el("li", `me tail${photo ? " pic" : ""}`);
    mine.dataset.key = key;
    mine.dataset.at = String(Date.now());
    // Her words fly from the field only when the field is where they came from.
    const from = !photo && words.value.trim() === entry.text ? words.getBoundingClientRect() : undefined;
    if (photo) {
      if (entry.photos.length > 1) mine.append(albumEl(entry.photos.map((f) => blobSrc(f))));
      else {
        const hero = el("div", "hero");
        const img = el("img", "") as HTMLImageElement;
        img.alt = "";
        if (entry.photos[0] !== undefined) void blobSrc(entry.photos[0]).then((src) => { img.src = src; });
        hero.append(img);
        mine.append(hero);
      }
      if (entry.text !== null) mine.append(el("p", "cap", entry.text));
      const reading = el("div", "cx-card");
      reading.append(dots());
      mine.append(reading);
    } else {
      const quoted = lastThreadEntries().find((e) => e.id === entry.replyToLineId);
      if (quoted !== undefined && quoted.kind === "text") mine.append(quoteEl(quoted.role, quoted.text, quoted.id));
      mine.append(el("p", "said", entry.text ?? ""));
    }
    let delivery: Delivery = { state: "sending", attempt: entry.id };
    const ts = stamp(timeFmt(new Date()));
    ts.append(tickMark(delivery.state));
    mine.append(ts);
    const line = { key, photo, done: false, rows: [mine] };
    // The tray and its caption leave in the same step the bubble comes, so the thread moves once.
    const composed = photo && sendingPhotos.length > 0;
    // Read before the tray empties: the photos fly from there into their cells.
    const tiles = composed ? [...chips.querySelectorAll<HTMLImageElement>(".thumb:not(.bad) img")].map((img) => ({ img, from: img.getBoundingClientRect() })) : [];
    if (list !== null) {
      busy = line;
      // To the end first: rows sliding the whole way a reader was up stretch the scroll height, and the
      // next jump to the end (the answer's dots) lands past it, with her bubble flying down from the top.
      toEnd(list);
      const tops = rowTops(list);
      const above = list.lastElementChild as HTMLElement | null;
      if (composed) {
        chips.replaceChildren();
        chips.hidden = true;
        whys.replaceChildren();
        if (words.value.trim() === (entry.text ?? "")) words.value = "";
      }
      list.append(mine);
      toEnd(list);
      // How far the lines above have to go up: her photo bubble comes the same way, from under them.
      const was = tops.get(above?.dataset.key ?? "");
      const rise = composed && was !== undefined ? was - above!.getBoundingClientRect().top : 0;
      for (const li of list.querySelectorAll<HTMLElement>(":scope > li[data-key]")) {
        const top = tops.get(li.dataset.key!);
        if (top !== undefined) slide(li, top);
      }
      // Aimed before the bubble is offset: at where its cells end up.
      if (tiles.length > 0) fly(tiles, [...mine.querySelectorAll(":scope > .album > img, :scope > .hero")]);
      if (rise > 0) slide(mine, mine.getBoundingClientRect().top + rise);
      else if (tiles.length === 0) arrive(mine, from);
    }
    const move = (to: Tick): void => {
      const next = moveDelivery(delivery, { to, attempt: entry.id });
      if (next === delivery) return;
      delivery = next;
      const mark = tickMark(next.state);
      ts.querySelector(".tick")?.remove();
      ts.append(mark);
      if (mark instanceof Element) popTick(mark);
    };
    return {
      sent: () => move("sent"),
      delivered: () => {
        move("delivered");
        if (photo || !mine.isConnected) return;
        const theirs = el("li", "them tail");
        theirs.dataset.key = `dots:${entry.id}`;
        theirs.append(sayBlock((col) => col.append(dots())));
        line.rows.push(theirs);
        const current = mine.parentElement!;
        current.append(theirs);
        if (readerUp === null) toEnd(current);
        arrive(theirs);
      },
      done: () => { line.done = true; },
      remove: () => { for (const row of line.rows) row.remove(); if (busy === line) busy = null; },
    };
  };

  /** Send her turn. A refusal stays HER bubble (#1520): kept held, the reason drawn on it with
      Delete, and her words never go back to the field. */
  const sendHers = async (
    entry: Parameters<typeof sendOrKeep>[0], retry = false,
    onSafe?: () => void | Promise<void>, accepted?: (r: MessageResponse | PhotoLast) => void,
  ): Promise<string | void> => {
    readerUp = null; // her own send lands her on the newest line
    const line = showBusy(entry);
    try {
      const said = await sendOrKeep(entry, {
        onResult: (r) => { rememberLive(r); accepted?.(r); }, onSent: line.sent, onDelivered: line.delivered, retry, ...(onSafe ? { onSafe } : {}),
      });
      line.done();
      return said;
    } catch (err) {
      line.remove();
      if (!(err instanceof ApiError) || uid === null) throw err;
      await keepHeld(entry, failureOf(err));
      // The kept line inside her bubble is the saying (`chat-held`) — announced, never a second
      // reason line under the thread.
      announce(refusalWords(err));
      return;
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
  const writeDraft = (): Promise<void> => {
    // While a line is edited the field holds that line: the stored draft stays the one she left.
    if (uid === null || !draftDirty || pin.state === "edit") return Promise.resolve();
    // The key rides along so a cross-tab rewrite of the photos row keeps it when the list is the
    // one it was sealed for (#1476) — never when a send holds photos out, since the saved list is
    // then a part of what the key was bound to.
    const keyParam = sendingPhotos.length === 0 ? attachKey : undefined;
    return chatDrafts.save(uid, draftPlace, words.value, photosUnknown ? null : draftPhotos(), keyParam);
  };
  const saveDraft = (): Promise<void> => writeDraft().catch((err: unknown) => console.warn("chat draft: save failed", err));
  const clearDraft = async (): Promise<void> => {
    if (uid === null) return;
    await chatDrafts.clear(uid, draftPlace).catch((err: unknown) => console.warn("chat draft: clear failed", err));
  };
  /** The composer as the mode says: the chips, the send's colour, and its NAME for what this press sends. */
  const armTell = (): void => {
    for (const b of wrap.querySelectorAll<HTMLButtonElement>(".fs-tell")) b.disabled = lockedSend();
    for (const x of chips.querySelectorAll<HTMLButtonElement>("button")) x.disabled = lockedSend();
  };
  /** What was picked and will not go: its tile shakes and leaves, its line stays until the next pick
      or send. */
  let refused: { file: File; why: string; left?: true }[] = [];
  const whys = el("div", "whys");
  comp.form.insertBefore(whys, chips);
  // One node a file for as long as it is listed: a redraw at every keystroke would reload its picture.
  const thumbs = new WeakMap<File, HTMLElement>();
  const thumb = (f: File, bad: boolean): HTMLElement => {
    let node = thumbs.get(f);
    if (node !== undefined && node.classList.contains("bad") === bad) return node;
    node = el("span", bad ? "thumb bad" : "thumb");
    node.title = f.name;
    if (bad) {
      node.append((f.name.includes(".") ? f.name.split(".").pop()! : "?").toUpperCase().slice(0, 4));
      void turnAway(node).then(() => {
        for (const r of refused) if (r.file === f) r.left = true;
        arm();
      });
    } else {
      const img = el("img", "") as HTMLImageElement;
      img.alt = f.name;
      void blobSrc(f).then((src) => { img.src = src; });
      node.append(img);
    }
    if (bad) {
      thumbs.set(f, node);
      pop(node);
      return node;
    }
    const x = el("button", "x") as HTMLButtonElement;
    x.type = "button";
    x.setAttribute("aria-label", fill(shellCopyFor(lang).removeFile, { name: f.name }));
    x.append(el("i", "ico i-x"));
    x.addEventListener("click", () => {
      attached = attached.filter((a) => a !== f); attachKey = undefined; draftDirty = true;
      arm();
    });
    node.append(x);
    thumbs.set(f, node);
    pop(node);
    return node;
  };
  /** Over the server's limit for typed words; an older server sends none, and nothing is judged. */
  const tooLong = (): boolean => words.value.trim().length > (me?.limits.maxTextChars ?? Infinity);
  const arm = (): Promise<void> => {
    // Photos on the wire are in her bubble; a failed send lists them again.
    const listed = [...attached.filter((f) => !sendingPhotos.includes(f)).map((f) => thumb(f, false)), ...refused.filter((r) => !r.left).map((r) => thumb(r.file, true))];
    if (listed.length !== chips.children.length || listed.some((n, i) => chips.children[i] !== n)) chips.replaceChildren(...listed);
    for (const x of chips.querySelectorAll<HTMLButtonElement>(".x")) x.disabled = lockedSend();
    chips.hidden = listed.length === 0;
    const said = refused.map((r) => `${r.file.name}: ${r.why}`);
    if (tooLong()) said.push(copy().phone.refusals.longTextTitle);
    // Rebuilt only when it changes, or the alert is read out at every keystroke.
    if (said.join("\n") !== [...whys.children].map((n) => n.textContent).join("\n")) {
      whys.replaceChildren(...said.map((line) => { const p = el("p", "why", line); p.setAttribute("role", "alert"); return p; }));
    }
    cfield.classList.toggle("on", attached.length > 0 || words.value.trim() !== "");
    send.disabled = lockedSend() || tooLong();
    armTell();
    // Send's NAME says what this press does — words, or the photos that are attached — because
    // the arrow does not.
    send.setAttribute("aria-label", attached.length > 0 && pin.state !== "edit" ? COPY.sendPhoto : shellCopyFor(lang).composerSend);
    voice?.sync();
    return saveDraft();
  };
  // THE PIN: what the next words answer, over the field. A meal being corrected has a draft of its own.
  const pinBox = el("div", "pin");
  const drawPin = (): void => {
    clear(pinBox);
    pinBox.hidden = pin.state === "none";
    if (pin.state === "none") return;
    const close = el("button", "ib") as HTMLButtonElement;
    close.type = "button";
    close.setAttribute("aria-label", logCopyFor(lang).close);
    close.append(el("i", "ico i-x"));
    close.addEventListener("click", () => { void setPin({ to: "none" }); words.focus(); });
    const meal = focusMeal();
    const [title, line] = pin.state === "correct"
      ? [names(pin.meal.items),
        `${kcalNumbers(lang)(pin.meal.kcal)} ${UNIT_KCAL[lang]} · ${timeFmt(new Date(pin.meal.ts), pin.meal.logged_zone)}`]
      : [pin.state === "edit" ? mealCopyFor(lang).phoneEdit : who(pin.role), pin.text];
    const said = el("div", "");
    said.append(el("b", "", title), el("span", "", line));
    pinBox.append(el("i", "rule"));
    if (meal !== null && (meal.photos ?? 0) > 0) {
      const img = el("img", "") as HTMLImageElement;
      img.alt = "";
      pinBox.append(img);
      void photoSrc(meal.id, 0).then((src) => { img.src = src; }).catch(() => { /* the pin still names the meal */ });
    }
    pinBox.append(said, close);
  };
  /** Each place keeps its own draft. The field's is stored where it was typed, and the new place's
      comes into the field, words and photos; nothing is carried over what a place already holds. */
  const movePlace = async (to: ReturnType<typeof chatDraftPlace>): Promise<void> => {
    if (to === draftPlace) return;
    if (uid === null) { draftPlace = to; attachKey = undefined; return; }
    try {
      // Words that could not be stored stay in the field.
      await writeDraft();
      const kept = await chatDrafts.load(uid, to);
      draftPlace = to;
      words.value = kept?.text ?? "";
      // Photos on the wire stay listed: a send that fails hands them back.
      attached = [...sendingPhotos, ...(kept?.photos ?? [])];
      attachKey = kept?.photoKey;
      draftDirty = false;
      photosUnknown = false;
    } catch (err) {
      console.warn("chat draft: move failed", err);
    }
  };
  /** The one writer of the pin; what follows a move is done here, after it. Moves run one at a time,
      and a send waits for them: it answers the pin she sees, not the one being left. */
  let pinning = 0;
  let pinned = Promise.resolve();
  const setPin = (move: PinMove): Promise<void> => {
    pinning++;
    pinned = pinned.then(() => changePin(move)).catch((err: unknown) => console.warn("chat pin: move failed", err)).finally(() => { pinning--; });
    return pinned;
  };
  const changePin = async (move: PinMove): Promise<void> => {
    const prev = pin;
    if (movePin(prev, move) === prev) return;
    // Out of the edit first, so photos picked during it are stored before the place changes.
    if (prev.state === "edit") { words.value = prev.stash; pin = NO_PIN; }
    await movePlace(chatDraftPlace(move.to === "correct" ? move.meal.id : null));
    pin = movePin(prev, move.to === "edit" ? { ...move, draft: words.value } : move);
    if (pin.state === "edit") words.value = pin.text;
    // A reload keeps a correction; no route change, so the thread stays where it is.
    const meal = focusMeal();
    const hash = meal === null ? "#/chat" : `#/chat?focus=${encodeURIComponent(meal.id)}`;
    if (wrap.isConnected && location.hash.startsWith("#/chat") && location.hash !== hash) history.replaceState(history.state, "", hash);
    drawPin();
    words.placeholder = composerPlaceholder();
    words.setAttribute("aria-label", words.placeholder);
    await arm();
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
  /** The one way a file gets in, from the chooser, a drop or a paste. */
  const attach = (files: File[]): void => {
    const max = me?.limits.maxPhotosPerMeal ?? Infinity;
    const stored = focusMeal()?.photos ?? 0;
    const { take, refused: no } = sortPicked(files, max - stored - draftPhotos().length);
    // A meal that already holds photos is full sooner than one send is: the count is the meal's then.
    const full = max === Infinity ? "" : stored > 0 ? fill(COPY.photosMax, { n: wholeNumbers(lang)(max) }) : countText(lang)(copy().photoLimit, max);
    refused = [...no.map((r) => ({ file: r.file, why: r.why === "kind" ? COPY.refusals["unsupported-image"]! : full }))];
    if (take.length > 0) {
      attached = [...attached, ...take];
      attachKey = undefined;
      draftDirty = true;
      photosUnknown = false;
    }
    arm();
  };
  // A file dropped on this screen lands in the tray.
  const layer = el("div", "droplayer");
  layer.hidden = true;
  layer.append(el("i", "ico i-upload"), el("b", "", COPY.dropPhotoHere), el("small", "", COPY.dropPhotoKinds));
  wrap.append(layer);
  dropsInto(layer, attach);
  picker.addEventListener("change", () => { attach([...(picker.files ?? [])]); picker.value = ""; });
  words.addEventListener("input", () => { draftDirty = true; arm(); });
  words.addEventListener("paste", (e) => {
    const files = [...(e as ClipboardEvent).clipboardData?.files ?? []];
    if (files.length === 0) return;
    e.preventDefault();
    attach(files);
  });
  comp.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (pinning > 0) { void pinned.then(() => comp.form.requestSubmit()); return; }
    if (lockedSend()) return;
    const sent = pin;
    // An edit is words alone: photos picked meanwhile wait in the composer.
    const files = sent.state === "edit" ? [] : attached;
    const meal = focusMeal();
    const text = words.value.trim();
    if ((files.length === 0 && text === "") || tooLong()) return;
    // A send starts clean: what was refused has been said.
    refused = [];
    // THE SERVER'S NUMBERS, off the profile, never compiled in: they differ between environments,
    // and a person should hear "too many" before the upload rather than after it.
    if (me !== null && files.length > 0) {
      const { maxPhotosPerMeal } = me.limits;
      const stored = meal?.photos ?? 0;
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
    const uploadKey = files.length > 0 && meal !== null ? (attachKey ??= crypto.randomUUID()) : undefined;
    turn(async () => {
      liveAnswer = null;
      // What goes up is the resized frame — the byte cap weighs it, not what was picked.
      const quality = PHOTO_KEEP_QUALITY;
      const edge = PHOTO_KEEP_MAX_EDGE;
      const shrunk = await shrinkPhotos(files, quality, edge, me?.limits.maxUploadBytes ?? MAX_UPLOAD_BYTES);
      const compress = appliedAt(files, shrunk, quality);
      const maxEdge = appliedAt(files, shrunk, edge);
      if (me !== null && shrunk.reduce((n, f) => n + f.size, 0) > me.limits.maxUploadBytes) {
        // The heaviest one is named and set aside; the rest and the words wait for the next press.
        const heavy = files[shrunk.indexOf(shrunk.reduce((a, b) => (b.size > a.size ? b : a)))]!;
        attached = attached.filter((f) => f !== heavy);
        attachKey = undefined;
        draftDirty = true;
        refused = [...refused, { file: heavy, why: COPY.photoTooLarge }];
        await arm();
        return;
      }
      // Several files are ANGLES OF ONE MEAL, `photo` fields like the app's.
      const form = new FormData();
      for (const f of shrunk) form.append("photo", f);
      if (compress !== undefined) form.append("compression", String(compress));
      if (maxEdge !== undefined) form.append("maxEdge", String(maxEdge));
      if (files.length > 0 && meal !== null) {
        // ANGLES ON THE FOCUSED MEAL, not a new turn: the sheet's upload posts to the meal's own
        // collection — the words in the box stay for the correction turn that reads them. The photos
        // STAY in the draft while the upload is out: no answer or a reload hands them back to the
        // composer, and the repeat goes under the SAME key, so the meal gains them once. They leave
        // the draft only when the server answered 'attached'.
        const key = uploadKey!;
        const sentPlace = draftPlace;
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
          await api<AttachPhotosResponse>(MEAL_PHOTOS(meal.id), { method: "POST", body: form });
          // Only the SENT files leave: a photo picked while the upload was out was never the
          // server's, and emptying the composer would drop it without a word (#1488).
          attached = attached.filter((f) => !files.includes(f));
          attachKey = undefined;
          // The pin moved while it was out: the sent photos leave the draft they were stored in.
          if (uid !== null && draftPlace !== sentPlace) {
            const left = await chatDrafts.load(uid, sentPlace);
            if (left !== null) await chatDrafts.save(uid, sentPlace, left.text, left.photos.filter((p) => !files.some((f) => f.name === p.name && f.size === p.size)));
          }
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
      // A send of words takes the pin with it; photos alone leave a reply pinned.
      const consumed = sent.state !== "none" && (files.length === 0 || sent.state === "correct");
      let cleared = false;
      const clearForSend = async (): Promise<void> => {
        cleared = true;
        words.value = ""; voice?.sent();
        await arm();
        // Cleared whole only when the composer truly holds nothing: a photo picked while this send
        // was shrinking or on the wire is still hers, the arm() above just wrote ITS row, and wiping
        // draft rows here would cost it to a reload before the answer (#1498). An edit wrote nothing,
        // so the draft it set aside stays.
        if (draftPhotos().length === 0 && sent.state !== "edit") await clearDraft();
        if (consumed) await setPin({ to: "none" });
      };
      /** The send threw: the words go back, and the pin they were sent under. */
      const giveBack = async (): Promise<void> => {
        if (cleared && consumed) {
          await setPin(sent.state === "edit" ? { ...sent, to: "edit", text, draft: words.value }
            : sent.state === "reply" ? { to: "reply", lineId: sent.lineId, role: sent.role, text: sent.text }
            : { to: "correct", meal: (sent as Extract<Pin, { state: "correct" }>).meal });
        }
        words.value = text; draftDirty = true; await arm();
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
        } catch (e) { sendingPhotos = []; await giveBack(); throw e; }
        finally { sendingPhotos = []; }
      }
      let accepted = false;
      try {
        const saved = await sendHers({
          id: crypto.randomUUID(), userId: uid ?? "", kind: "text", text, photos: [],
          capturedAt: new Date().toISOString(),
          ...(meal !== null ? { focusMealId: meal.id } : {}),
          ...(sent.state === "reply" ? { replyToLineId: sent.lineId }
            : sent.state === "edit" && sent.quoted !== undefined ? { replyToLineId: sent.quoted } : {}),
        }, false, clearForSend, (r) => { accepted = keepsALine(r); });
        // The edited line goes only once the server keeps the new words; a failed delete keeps it.
        if (sent.state === "edit" && accepted) {
          await api(MESSAGE(sent.lineId), { method: "DELETE" }).catch((err: unknown) => console.warn("chat edit: the old line stays", err));
        }
        return saved;
      } catch (e) { await giveBack(); throw e; }
    }, false);
  });
  drawPin();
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
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (veil !== null) closeLog();
    // The pin goes, what is typed stays. A sheet or a dialog over the chat takes its own Escape.
    else if (pin.state !== "none" && wrap.querySelector('[role="dialog"]') === null) void setPin({ to: "none" });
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
        if (pin.state === "edit" || words.value.trim() !== "" || attached.length > 0) { sendText(q); return; }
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
  wrap.append(el("h1", "visually-hidden", shellCopyFor(lang).navChat), thread, notice, pinBox, comp.form);
  // What the turn that was out said, if it answered after its own screen was gone.
  const carried = takeCarried();
  if (carried !== null) tell(carried === kept() ? keptNotice(uid) : carried);
  return wrap;
}
