// ── The streak goal, asked on Home (#3933) ──────────────────────────────────────────────────────
//
// The app's onboarding/streak (board 19c-streak) as a sheet over Home: the ask, the four goals with
// their kg on THIS plan, none preselected; a row is the answer. It is asked while the goal is
// unanswered, once per page load — every account type, paid or not, because every path after the
// first verdict (the first-meal offer, the log's `#/pay?blocked`) ends on Home. The app's screen
// has no way out, so the person picks; the web's Escape, or leaving Home, puts it off until the
// next page load.
import type { ProfileResponse, OnboardingContentResponse } from "@eait/shared/contract";
import { onboardingContentFor } from "../../shared/onboarding-content.ts";
import { screenOptions, type OnboardingContent } from "../../shared/onboarding.ts";
import { streakDelta } from "../../shared/onboarding-chat.ts";
import { STREAK_GOALS } from "../../shared/types.ts";
import { Unauthenticated, api } from "../api.ts";
import { youCopyFor } from "../../shared/app/you-copy.ts";
import { el, keptWords, lang, patchProfile, refreshProfile, render } from "../shell.ts";
import { isHome } from "../route.ts";

/** Asked while the account is onboarded, has logged a meal, and has no goal. Entitlement and
    refusal do not enter it: unlike `firstMealDue`, this is for every account. */
export const streakDue = (me: ProfileResponse): boolean =>
  me.onboarded && me.hasLoggedMeal && (me.profile.streak_goal_days ?? null) === null;

interface Words { ask: string; labels: Record<string, string> }

/** The app's `askLine` (mobile lib/onboarding/steps.tsx) plus the four labels, or null where the
    content lacks the ask or any label. */
function wordsOf(content: OnboardingContent | undefined, me: ProfileResponse): Words | null {
  const screen = content?.screens.find((x) => x.id === "streak");
  const ask = screen?.asks.streak_goal_days;
  const cb = me.profile.counted_before;
  const line = (cb ? ask?.variants?.[cb]?.[0] : undefined) ?? ask?.lines[0] ?? "";
  const opts = content ? screenOptions(content, "streak") : {};
  const labels: Record<string, string> = {};
  for (const days of STREAK_GOALS) labels[days] = opts[String(days)]?.label ?? "";
  return line !== "" && Object.values(labels).every((l) => l !== "") ? { ask: line, labels } : null;
}

/** Opens the sheet on the document, or returns false when there are no words to ask with. Its
    own class `sask` tells it from every other sheet over Home. The app's streak screen has no way
    out; the web's Escape is a web-only dismiss that writes nothing. */
export function openStreakAsk(me: ProfileResponse): boolean {
  const words = wordsOf(onboardingContentFor(lang), me);
  if (words === null) return false;
  let sheet: HTMLElement | null = null;
  let busy = false;
  let noticed = false;
  // Focus goes back where it was when the sheet closes, as panel.ts does.
  const before = document.activeElement as HTMLElement | null;

  const close = (): void => {
    sheet?.remove();
    sheet = null;
    if (before?.isConnected) before.focus();
    document.removeEventListener("keydown", onKey);
    removeEventListener("hashchange", onHash);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const onHash = (): void => { if (!isHome(location.hash)) close(); };

  const draw = (w: Words): HTMLElement => {
    const scrim = el("div", "fscrim sask");
    const dlg = el("div", "card fsheet fnarrow rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", w.ask);
    dlg.append(el("b", "sask-h", w.ask));
    const notice = el("p", "");
    notice.setAttribute("role", "alert");
    const rows = el("div", "opts fstreak");
    for (const days of STREAK_GOALS) {
      // Asked only while the goal is unanswered, so no row is selected: a tap answers (#4227).
      const row = el("button", "opt") as HTMLButtonElement;
      row.type = "button";
      row.setAttribute("aria-pressed", "false");
      row.append(el("span", "ol", w.labels[days]!));
      const kg = streakDelta(me.profile, days, lang);
      if (kg !== null) row.append(el("span", "end num", kg));
      row.addEventListener("click", () => {
        if (busy) return;
        busy = true;
        patchProfile({ streak_goal_days: days }).then(() => {
          close();
          // The cache still holds the unanswered goal: re-read it, and render either way. A failed
          // read keeps the cached profile (the ask is spent for this load), so Home still draws.
          void refreshProfile()
            .catch((err: unknown) => { console.warn("[eait] profile re-read after the streak goal failed", err); })
            .finally(() => { void render(); });
        }, (err: unknown) => {
          // The session is over: the render that follows draws the signed-out state, as you.ts does.
          if (err instanceof Unauthenticated) { close(); void render(); return; }
          console.warn("[eait] streak goal not saved", err);
          noticed = true;
          notice.className = "notice";
          notice.textContent = keptWords(err, youCopyFor(lang).web.saveFailedBody);
        }).finally(() => { busy = false; });
      });
      rows.append(row);
    }
    dlg.append(rows, notice);
    scrim.append(dlg);
    return scrim;
  };

  const show = (w: Words): void => {
    // A redraw keeps the row the person had moved to; the first draw focuses the first option (nothing is preselected).
    const rowsOf = (s: HTMLElement | null): HTMLElement[] => [...(s?.querySelectorAll<HTMLElement>(".opt") ?? [])];
    const focused = rowsOf(sheet).indexOf(document.activeElement as HTMLElement);
    const next = draw(w);
    if (sheet !== null) sheet.replaceWith(next); else document.body.append(next);
    sheet = next;
    (rowsOf(next)[focused] ?? next.querySelector<HTMLElement>(".opt"))?.focus();
  };
  const same = (a: Words, b: Words): boolean =>
    a.ask === b.ask && STREAK_GOALS.every((d) => a.labels[d] === b.labels[d]);

  show(words);
  document.addEventListener("keydown", onKey);
  addEventListener("hashchange", onHash);
  // The served revision (the admin's words, or an experiment's) replaces the compiled one — but
  // never under a save in flight or over a refusal the person is reading.
  void api<OnboardingContentResponse>(`/onboarding?lang=${lang}`).then((res) => {
    const served = wordsOf(res?.content, me);
    if (served !== null && !same(served, words) && sheet !== null && !busy && !noticed) show(served);
  }).catch((err: unknown) => { console.warn("[eait] streak ask: served words not loaded", err); });
  return true;
}
