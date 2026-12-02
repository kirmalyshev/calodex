// ── The streak goal, asked on Home (#3906) ──────────────────────────────────────────────────────
//
// The app's onboarding/streak (board 19c-streak) as a sheet over Home: the ask, the four goals with
// their kg on THIS plan, 14 preselected; a row is the answer. It is asked once the account has a
// meal and no goal — every account type, paid or not, because every path after the first verdict
// (the first-meal offer, the log's `#/pay?blocked`) ends on Home.
import type { ProfileResponse, OnboardingContentResponse } from "@eait/shared/contract";
import { onboardingContentFor } from "../../shared/onboarding-content.ts";
import { screenOptions, type OnboardingContent } from "../../shared/onboarding.ts";
import { streakDelta } from "../../shared/onboarding-chat.ts";
import { DEFAULT_STREAK_GOAL, STREAK_GOALS } from "../../shared/types.ts";
import { api } from "../api.ts";
import { el, forgetProfile, lang, patchProfile, refusalWords, render } from "../shell.ts";
import { routeBase } from "../route.ts";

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

/** Opens the sheet on the document. The app's streak screen has no way out; the web's Escape is a
    web-only dismiss that writes nothing, and Home does not ask again this page load. */
export function openStreakAsk(me: ProfileResponse): void {
  let words = wordsOf(onboardingContentFor(lang), me) ?? { ask: "", labels: {} };
  let sheet: HTMLElement | null = null;
  let busy = false;

  const close = (): void => {
    sheet?.remove();
    sheet = null;
    document.removeEventListener("keydown", onKey);
    removeEventListener("hashchange", onHash);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const onHash = (): void => { if (routeBase(location.hash) !== "#/") close(); };

  const draw = (): HTMLElement => {
    const scrim = el("div", "fscrim");
    const dlg = el("div", "card fsheet fnarrow rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", words.ask);
    dlg.append(el("b", "d d22", words.ask));
    const notice = el("p", "");
    notice.setAttribute("role", "alert");
    const rows = el("div", "opts fstreak");
    for (const days of STREAK_GOALS) {
      const picked = days === DEFAULT_STREAK_GOAL;
      const row = el("button", `opt${picked ? " sel" : ""}`) as HTMLButtonElement;
      row.type = "button";
      row.setAttribute("aria-pressed", String(picked));
      row.append(el("span", "ol", words.labels[days] ?? String(days)));
      const kg = streakDelta(me.profile, days, lang);
      if (kg !== null) row.append(el("span", "end num", kg));
      row.addEventListener("click", () => {
        if (busy) return;
        busy = true;
        patchProfile({ streak_goal_days: days }).then(() => {
          forgetProfile();
          close();
          void render();
        }, (err: unknown) => {
          notice.className = "notice";
          notice.textContent = refusalWords(err);
        }).finally(() => { busy = false; });
      });
      rows.append(row);
    }
    dlg.append(rows, notice);
    scrim.append(dlg);
    return scrim;
  };

  const show = (): void => {
    const next = draw();
    if (sheet === null) document.querySelector(".fscrim")?.remove();
    if (sheet !== null) sheet.replaceWith(next); else document.body.append(next);
    sheet = next;
    next.querySelector<HTMLElement>(".opt.sel")?.focus();
  };

  show();
  document.addEventListener("keydown", onKey);
  addEventListener("hashchange", onHash);
  // The served revision (the admin's words, or an experiment's) replaces the compiled one.
  void api<OnboardingContentResponse>(`/onboarding?lang=${lang}`).then((res) => {
    const served = wordsOf(res?.content, me);
    if (served !== null && sheet !== null) { words = served; show(); }
  }).catch(() => {});
}
