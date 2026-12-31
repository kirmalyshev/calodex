// You — the account's own surface (web/you.html, phone/web-you-narrow.html; the redesign pass is
// eait#474, the remaining panels #477). Two columns at desktop width: the left is the board's
// order — the identity card's fact line, then the plan card whose "edit" opens the profile
// editor PANEL and whose figures open "How we got there"; the right is the flat rows (Apple
// Health · Subscription · Account · Units · Language · Telegram · Support) and the sign-out
// card. The day column is gone — the day is Home's — and the bar carries the shared
// pair (streak chip · calendar button) with no ‹ › anywhere.
//
// EVERY NUMBER IS THE SERVER'S. The plan figures come off `targets`, the trial's day off
// `entitlement.trialDaysLeft` (the server counts it — a client that counts dates disagrees with
// the reminders, #97), the provenance off `/v1/weights`. The panels PATCH and redraw off the
// recomputed view. Nothing here derives a target or counts a day.

import { clearQueue } from "../queue.ts";
import { subscriptionSourceNote } from "../subscription-source.ts";
import { localDate } from "../../shared/dates.ts";
import { subscriptionState, TRIAL_DAYS } from "../../shared/entitlement.ts";
import { PROVIDER_NAME, signsIn } from "../../shared/contract.ts";
import { countText, dayMonthAt, decimalInputNumbers, LANG_LABEL, LANGS_READY, UNIT_KCAL, kcalNumbers, listConjunction, numbers, parseDecimalInput, spellUnit, weekdayDayMonthAt, wholeNumbers } from "../../shared/lang.ts";
import {
  countryLabel, countryMatches, countryOptions, medicalOptionValues, screenOptions, screenOptionValues,
} from "../../shared/onboarding.ts";
import { dietsOf, medicalOptionsOf, toggleDiet } from "../../shared/restrictions.ts";
import { checkDirection } from "../../shared/onboarding-chat.ts";
import { chatCopyFor } from "../../shared/onboarding-chat-copy.ts";
import { onboardingContentFor } from "../../shared/onboarding-content.ts";
import {
  weightDisplayValue, weightToKg, type UnitSystem,
} from "../../shared/ui/units.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { payCopyFor } from "../../shared/app/pay-copy.ts";
import { shellCopyFor } from "../../shared/app/shell-copy.ts";
import { signupCopyFor } from "../../shared/app/signup-copy.ts";
import { youCopyFor, youFacts } from "../../shared/app/you-copy.ts";
import type {
  ActivityLevel, CountryCode, Diet, Goal, MedicalOptionId, OnboardingContent,
} from "@eait/shared";
import type {
  IdentitiesResponse, OnboardingContentResponse, PairCodeResponse,
  PlanProjection, ProfileRejected, ProfileResponse, WeightsResponse,
} from "@eait/shared/contract";
import { assistantsCard } from "./you-assistants.ts";
import { pushRows } from "./you-push.ts";
import { mealReminderRows } from "./you-reminders.ts";
import { milestonesCopyFor } from "../../shared/app/milestones-copy.ts";
import { microGoalsCopyFor } from "../../shared/app/micro-goals-copy.ts";
import { MICRO_GOAL_MAX } from "../../shared/micro-goals.ts";
import { api, apiSend, ApiError, recentWorkoutDays, signOut, Unauthenticated } from "../api.ts";
import { healthLabel } from "../../shared/health-copy.ts";
import { workoutIconSvg } from "../../shared/workout-icons.ts";
import { profileWorkouts } from "../workouts-view.ts";
import { fillCopy as fill } from "../copy.ts";
import { kitEl, macEl } from "../kit.ts";
import { ico } from "../../shared/ui/kit.ts";
import { outbox } from "../outbox.ts";
import { chatDrafts } from "../draft-keep.ts";
import { closeAllPanels, openDialog, openPanel, toast } from "../panel.ts";
import { sourcesCopyFor } from "../../shared/app/sources-copy.ts";
import { heldPlanArc, holdPlanArc, renderPlan } from "./plan.ts";
import { openWeighIn } from "../weigh.ts";
import * as analytics from "../analytics.ts";
import {
  patchProfile,
  clear, COPY, el, forgetProfile, keptWords, lang, onTabReturn, refreshProfile, refusalWords, render, setHeldProposal,
  setLastThread, sourcesRow, type Frame,
} from "../shell.ts";
import { profileBar } from "../shell.ts";
import { goalPrefsCard } from "./goal.ts";
import { bindDecimalInput } from "../decimal-input.ts";

/** How long Settings waits for the assistants card before it draws its rows without it. */
const ASSISTANTS_WAIT_MS = 1000;

export async function youScreen(frame: Frame, mode: "profile" | "settings" = "profile"): Promise<HTMLElement> {
  const wrap = el("section", "you");
  // One h1 per page, clipped for the landmark — the boards draw no centred title on web.
  if (mode === "profile") wrap.append(el("h1", "visually-hidden", shellCopyFor(lang).navProfile));
  let me = frame.me;
  if (me === null) {
    wrap.append(el("p", "notice", COPY.somethingWrong));
    return wrap;
  }

  const you = youCopyFor(lang);
  const pay = payCopyFor(lang);
  const H = homeCopyFor(lang);
  const n = numbers(lang);
  const nWhole = wholeNumbers(lang);
  // The account's timezone and its today — the server's calendar, never UTC's.
  const zone = me.timezone;
  const today = localDate(zone);

  // The bar's right side and the narrow board's strip — the pair every Profile page draws.
  const { cal, strip } = profileBar(frame, zone);

  let saving = false;
  let drawing = 0;
  let subscriptionRowEl: HTMLElement | null = null;

  /** One shared alert line for a refused write — under the card that asked for it. */
  const noticeFor = (): { notice: HTMLElement; tell: (w: string | null) => void } => {
    const notice = el("p", "notice");
    notice.setAttribute("role", "alert");
    notice.hidden = true;
    return { notice, tell: (w) => { notice.textContent = w ?? ""; notice.hidden = w === null; } };
  };

  // ── LEFT: the identity card and the plan card. ──────────────────────────────────────────────

  // The fact line comes out of `youFacts` — the age is the server's own `me.age`, the pieces are
  // whole templates, and the declared conditions are `listConjunction`'s list, never a join.
  let content: OnboardingContent | null = null;
  const facts = (): string => youFacts(lang, {
    age: me!.age,
    heightCm: me!.profile.height_cm,
    restrictions: me!.profile.restrictions,
    medicalOptions: screenOptions(content ?? onboardingContentFor(lang), "medical"),
    units: units(),
  });

  const units = (): UnitSystem => me!.profile.units ?? "metric";

  // The Subscription row's dates — "24 Oct" in the language's own locale, the year joining only
  // when the expiry falls in a different one (`dayMonthAt` in shared/lang.ts).
  const subDate = (iso: string): string => dayMonthAt(lang, zone, new Date(iso));

  const identityCard = (): HTMLElement => {
    const card = el("div", "card idcard");
    const av = el("span", "av");
    // An icon, never a lettered avatar, and NO name line: the board's "Anna" and its "A" were
    // fixture data — nothing stores a name (design-pro, eait#97 / ieat-app#929).
    av.append(kitEl(`<i class="ico i-person" aria-hidden="true"></i>`));
    card.append(av, el("span", "facts", facts()));
    return card;
  };

  // ── The plan card — the figures off `targets`; "edit" opens the editor panel. ───────────────

  const planCard = (): HTMLElement => {
    const card = el("div", "card rise rc-1");
    const head = el("div", "row between");
    head.append(el("span", "lab", you.planLabel));
    const edit = el("button", "elink", you.planEdit) as HTMLButtonElement;
    edit.type = "button";
    edit.addEventListener("click", () => openEditor());
    head.append(edit);
    card.append(head);

    const t = me!.targets;
    // Spans, not divs — the figure sits inside the `planhit` BUTTON, whose content model is
    // phrasing content; the classes' own display rules keep the board's arrangement.
    const fig = el("span", "planfig");
    fig.append(
      kitEl(`<i class="ico i-kcal" aria-hidden="true"></i>`),
      el("b", "d d22 num", `${kcalNumbers(lang)(t.kcal)}${UNIT_KCAL[lang]}`),
      // The space lives INSIDE the span — adjacent elements carry no whitespace.
      el("span", "t13 m", ` ${you.perDay}`),
    );
    // The board's single row: "109g · 13g sat fat" — the icon carries the macro's name, the
    // text is grams; sat fat takes the short noun the macro cards use, not the verdict's long one.
    const chips = [
      { name: "protein" as const, text: fill(you.grams, { g: nWhole(t.protein_g) }) },
      // The sat-fat figure exists only when a restriction was declared, like the target itself.
      ...(t.satfat_g !== undefined
        ? [{ name: "fat" as const, text: fill(you.satFatGrams, { g: nWhole(t.satfat_g), noun: H.macros.satFat.name }) }]
        : [{ name: "fat" as const, text: fill(you.grams, { g: nWhole(t.fat_g) }) }]),
    ];
    const macrow = el("span", "macs");
    for (const c of chips) macrow.append(macEl(c.name, c.text));
    const foot = el("span", "row between");
    foot.append(macrow);
    // The figures are the door to "Your plan", a panel, the
    // same tap the phone's plan card takes to /you/plan. One button over the figure and the
    // macros, so the target is discoverable rather than a corner of it.
    const door = el("button", "planhit") as HTMLButtonElement;
    door.type = "button";
    door.setAttribute("aria-label", fill(you.phone.labeledValue, {
      label: you.planLabel,
      value: fill(you.kcalADay, { kcal: kcalNumbers(lang)(t.kcal) }),
    }));
    door.addEventListener("click", () => void openPlan());
    door.append(fig, foot);
    card.append(door);
    return card;
  };

  // ── The flat card: the account rows the board draws in one quiet list — value + chevron where
  // the row opens something, a plain row where the boards draw none (Apple Health opens nothing —
  // "on your iPhone"; ieat-app STATES). ─────────────────────────────────────────────────────────

  const labeledValue = (label: string, value: string): string => fill(you.phone.labeledValue, { label, value });

  /** A label + value row: a plain div when it opens nothing, a button with the chevron when it does. */
  function optRow(label: string, value: string): HTMLElement;
  function optRow(label: string, value: string, onOpen: () => void): HTMLButtonElement;
  function optRow(label: string, value: string, onOpen?: () => void): HTMLElement {
    if (onOpen === undefined) {
      const row = el("div", "opt");
      row.append(el("span", "ot", label), el("span", "ov", value));
      return row;
    }
    const b = el("button", "opt") as HTMLButtonElement;
    b.type = "button";
    b.append(
      el("span", "ot", label),
      el("span", "ov", value),
      kitEl(`<i class="ico i-chevron-right" aria-hidden="true"></i>`),
    );
    b.setAttribute("aria-label", value === "" ? label : labeledValue(label, value));
    b.addEventListener("click", onOpen);
    return b;
  }

  /** The WAI radio pattern over the buttons one group holds: the checked radio is the group's one
   *  Tab stop, and an arrow moves both selection and focus. `redrawnRoot` is the panel body when
   *  picking redraws the rows — the fresh group's checked radio takes the focus the redraw dropped.
   *  `selectOnly` is for a group whose click commits: its arrows move the held row, and Enter,
   *  Space or a click commits it. */
  const radioKeys = (group: HTMLElement, redrawnRoot?: HTMLElement, selectOnly = false): (() => void) => {
    const radios = (): HTMLElement[] => [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter((r) => !r.hidden);
    const rove = (): void => {
      const rs = radios();
      const held = rs.find((r) => r.getAttribute("aria-checked") === "true") ?? rs[0];
      for (const r of rs) r.tabIndex = r === held ? 0 : -1;
    };
    const select = (held: HTMLElement): void => {
      for (const r of radios()) {
        const on = r === held;
        r.classList.toggle("sel", on);
        r.setAttribute("aria-checked", String(on));
        r.querySelector(".pck")?.remove();
        if (on) r.append(el("span", "pck", "✓"));
      }
    };
    rove();
    group.addEventListener("keydown", (e) => {
      if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(e.key)) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const rs = radios();
      const at = rs.indexOf(document.activeElement as HTMLElement);
      if (at === -1 || rs.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
      const next = rs[(at + step + rs.length) % rs.length]!;
      const label = group.getAttribute("aria-label");
      next.focus();
      if (selectOnly) { select(next); rove(); return; }
      next.click();
      if (group.isConnected) { rove(); return; }
      if (redrawnRoot === undefined) return;
      const fresh = [...redrawnRoot.querySelectorAll<HTMLElement>('[role="radiogroup"]')]
        .find((g) => g.getAttribute("aria-label") === label);
      fresh?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    });
    return rove;
  };

  /** The units/language pickers — the phone's sheet as a panel: the options, the one held ticked
   *  and `sel` (600, as the editor's held row). One of them is held, so they are radios. */
  const pickPanel = (
    title: string,
    options: readonly { value: string; label: string }[],
    current: string,
    onPick: (value: string) => void,
  ): void => {
    const { body, close } = openPanel(title);
    // The body holds only the options, so it is the group (a wrapper would drop .pbody's gap).
    body.setAttribute("role", "radiogroup");
    body.setAttribute("aria-label", title);
    for (const o of options) {
      const held = o.value === current;
      const b = el("button", `opt pickrow${held ? " sel" : ""}`) as HTMLButtonElement;
      b.type = "button";
      b.append(el("span", "ot", o.label));
      if (held) b.append(el("span", "pck", "✓"));
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(held));
      b.addEventListener("click", () => { close(); onPick(o.value); });
      body.append(b);
    }
    radioKeys(body, undefined, true);
  };

  /** A PATCH whose failure lands as a line under the rows it was made on, the control re-armed. */
  const patch = async (body_: Record<string, unknown>, onError: (err: unknown) => void): Promise<void> => {
    try {
      const res = await patchProfile(body_);
      me = res;
      forgetProfile();
      void draw();
    } catch (err) {
      onError(err);
    }
  };

  const subscriptionValue = (): string => {
    // The board's trial is one of five; `subscriptionState` is the one rule and the date is
    // "24 Oct" in the language's locale, the year only off this year.
    const sub = subscriptionState(me!.entitlement);
    return sub.kind === "trial" ? fill(you.freeTrialDay, { n: nWhole(Math.max(1, trialLength() - sub.daysLeft)) })
      : sub.kind === "until" ? fill(you.subscriptionUntil, { date: subDate(sub.date) })
      : sub.kind === "lifetime" ? you.subscriptionLifetime
      : sub.kind === "ended"
        ? (sub.date === null ? you.subscriptionEndedNoDate : fill(you.subscriptionEnded, { date: subDate(sub.date) }))
      : you.subscriptionFree;
  };

  const subscriptionRow = (): HTMLElement => {
    // A live one opens its status panel; an account with nothing to show goes to #/pay, the web's
    // one surface that can change it (ended included — resubscribing IS its panel). Which one is
    // read when the row is pressed, not when it is drawn: the same button survives the redraw.
    return optRow(you.subscription, subscriptionValue(), () => {
      if (me!.entitlement.active) openSubscription();
      else location.hash = "#/pay";
    });
  };

  const updateSubscriptionRow = (): void => {
    const row = subscriptionRowEl;
    if (row?.isConnected !== true) return;
    // Paint the same button, never replace it: this row is the opener the panel gives focus back to.
    const value = subscriptionValue();
    const shown = row.querySelector(".ov");
    if (shown !== null) shown.textContent = value;
    row.setAttribute("aria-label", labeledValue(you.subscription, value));
  };

  const rowsCard = (ids: IdentitiesResponse | null, noticeBox: { tell: (w: string | null) => void }): HTMLElement => {
    const card = el("div", "card flat urows");
    // Profile's one card — Milestones, Subscription, then the door to Settings.
    if (mode === "profile") {
      card.append(optRow(milestonesCopyFor(lang).title, "", () => { location.hash = "#/you/milestones"; }));
      const row = subscriptionRow();
      subscriptionRowEl = row;
      card.append(row);
      card.append(optRow(COPY.settings, "", () => { location.hash = "#/you/settings"; }));
      return card;
    }
    // Read-only — the boards' "on your iPhone": there is no web page for Health (ieat-app STATES).
    card.append(optRow(you.appleHealth, you.web.healthOnPhone));
    // The sign-in providers, minus the device credential — "Apple" the way the board writes it.
    // More than one lists the language's own way — `listConjunction`, not a hand-joined " · ".
    const providers = (ids?.identities ?? [])
      .map((i) => i.provider)
      .filter((p) => signsIn(p) && p !== "device")
      .map((p) => PROVIDER_NAME[p] ?? p);
    const accountRow = optRow(you.account, listConjunction(lang, providers), () => openAccount(ids, providers));
    card.append(accountRow);
    void pushRows(accountRow, you.web);
    // Reminders follow the push rows, which insert themselves straight after Account.
    const remindersAt = el("div", "");
    remindersAt.hidden = true;
    card.append(remindersAt);
    void mealReminderRows(remindersAt, you.reminders, you.web, lang, () => void draw());

    // Units — the display system only; the profile stores metric and PATCH writes the preference.
    card.append(optRow(
      you.web.units,
      units() === "imperial" ? you.web.unitsImperial : you.web.unitsMetric,
      () => pickPanel(you.web.units, [
        { value: "metric", label: you.web.unitsMetric },
        { value: "imperial", label: you.web.unitsImperial },
      ], units(), (v) => {
        noticeBox.tell(null);
        void patch({ units: v }, (err) => {
          console.error(err);
          noticeBox.tell(refusalWords(err));
        });
      }),
    ));

    // Language — the same picker; the option labels are the languages' own names, never
    // translated (LANG_LABEL), and a landed write reloads: the whole surface's copy changes.
    card.append(optRow(you.phone.language, LANG_LABEL[lang], () => {
      pickPanel(you.phone.language, LANGS_READY.map((c) => ({ value: c, label: LANG_LABEL[c] })), lang, (v) => {
        noticeBox.tell(null);
        void patchProfile({ lang: v }).then(() => location.reload())
          .catch((err: unknown) => { console.error(err); noticeBox.tell(refusalWords(err)); });
      });
    }));
    card.append(optRow(sourcesCopyFor(lang).settingsEntry, "", () => { location.hash = "#/sources"; }));

    // The Support row (#200) — only while the operator configured a donation URL; the provider
    // names beside it are brands and stay untranslated.
    const donate = ([
      [me!.donate.github, "GitHub Sponsors"],
      [me!.donate.kofi, "Ko-fi"],
      [me!.donate.buyMeACoffee, "Buy Me a Coffee"],
    ] as const).flatMap(([url, name]) => url === null ? [] : [{ url, name }]);
    if (donate.length > 0) {
      const box = el("span", "ov");
      donate.forEach(({ url, name }, i) => {
        if (i > 0) box.append(document.createTextNode(" · "));
        const a = el("a", "", name) as HTMLAnchorElement;
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        box.append(a);
      });
      const row = el("div", "opt");
      row.append(el("span", "ot", you.web.support), box);
      card.append(row);
    }

    if (me!.telegramBot !== null) {
      // The code is minted at the TAP, not when the page is drawn: it lives five minutes, and the
      // bot has to receive it inside them. A navigation, so no CSP directive is involved.
      const bot = me!.telegramBot;
      const tg = optRow(COPY.connectTelegram, "", () => {
        tg.disabled = true;
        void api<PairCodeResponse>("/auth/pair", { method: "POST" })
          .then(({ code }) => { location.assign(`https://t.me/${bot}?start=${code}`); })
          .catch(() => { tg.querySelector(".ot")!.textContent = COPY.telegramFailed; })
          .finally(() => { tg.disabled = false; });
      });
      card.append(tg);
    }
    return card;
  };

  /** Sign this browser out — the turns it was keeping go first (they are the account's, photos
      included): a sign-out the network refuses must still take them, and a storage that refuses
      must not keep the person signed in. Deletion lands here too — the account is already gone
      on the server, and what is left is the local teardown. */
  const leave = async (): Promise<void> => {
    // FIRST: a send still out when this begins may throw into its catch after the rows are gone,
    // and its re-arm must not write them back.
    chatDrafts.closeWrites();
    await outbox.clear().catch(() => {});
    await clearQueue();
    await chatDrafts.clear().catch(() => {});
    await signOut();
    analytics.reset();
    closeAllPanels();
    forgetProfile();
    setHeldProposal(null);
    setLastThread([]);
    location.hash = "#/";
    await render();
  };

  // ── Refer a friend (#899): one Share link button, the counts under it — never who. ───────────

  const referralCard = (): HTMLElement | null => {
    const r = me!.referral;
    // A server older than the field sends none, and there is no link to share then.
    if (!r?.link) return null;
    const R = you.referral;
    const card = el("div", "card refcard");
    card.setAttribute("aria-label", R.label);
    card.append(el("span", "lab", R.label), el("p", "t13 m", R.body));
    const btn = el("button", "cta p") as HTMLButtonElement;
    btn.type = "button";
    btn.append(kitEl(`<i class="ico i-share" aria-hidden="true"></i>`), document.createTextNode(R.share));
    // The share sheet where the browser has one, else the clipboard. Counted when it FINISHED —
    // a cancelled sheet counts nothing — by a channel label only: a browser does not say which app.
    const counted = (via: string) => {
      analytics.capture("referral_shared", { via });
      return apiSend("/referral/shared", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ via }),
      }).catch(() => {});
    };
    btn.addEventListener("click", () => {
      const text = fill(R.shareText, { link: r.link });
      if (typeof navigator.share === "function") {
        void navigator.share({ text }).then(() => counted("web-share"), () => {});
        return;
      }
      void navigator.clipboard?.writeText(text).then(() => { toast(R.copied); void counted("copy"); }, () => {});
    });
    card.append(btn);
    // The board's lines (you-referral-pending / -earned), plural in every language by `countText`.
    const count = countText(lang);
    const joined = count(R.friendsJoined, r.joined);
    const earned = r.weeksEarned > 0 ? [count(R.weeksEarned, r.weeksEarned)] : [];
    const counts = r.weeksEarned > 0 || r.subscribed > 0
      ? [`${joined} · ${count(R.friendsSubscribed, r.subscribed)}`]
      : r.joined > 0 ? [`${joined} · ${R.onFreeWeek}`, R.pending] : [];
    // What the weeks mean for THIS account, both the server's numbers: the bank behind a running
    // subscription (whole weeks when it is whole weeks, else days — a lapse spends whole days), or
    // the date while the bonus is the grant keeping the account in. Never both: the server sends
    // `bonusUntil` only with no live subscription, and `bankedDays` only with one.
    const banked = r.bankedDays ?? 0;
    const bonus = me!.entitlement.bonusUntil ?? null;
    const own = banked > 0
      ? [banked % 7 === 0 ? count(R.bankedWeeks, banked / 7) : count(R.bankedDays, banked)]
      // The template's full stop ends the sentence; a short date that already ends in one (fr, de,
      // ru: "30. Okt.", "30 oct.", "30 окт.") gives it up rather than print two.
      : bonus !== null ? [fill(R.until, { date: subDate(bonus).replace(/\.$/, "") })] : [];
    const lines = [...earned, ...own, ...counts];
    if (lines.length > 0) {
      const st = el("div", "refst");
      for (const l of lines) st.append(el("div", "t13", l));
      card.append(st);
    }
    return card;
  };

  const signOutCard = (): HTMLElement => {
    const card = el("div", "card flat urows");
    // The board's bare action row — it signs out, it does not navigate, so no chevron.
    const out = el("button", "opt") as HTMLButtonElement;
    out.type = "button";
    out.append(el("span", "ot", COPY.signOut));
    out.addEventListener("click", () => { void leave(); });
    card.append(out);
    return card;
  };

  // ── The profile editor panel (web/you-profile.html) — the phone's you/profile.tsx mirrored:
  // the rows in one list, a tap expands the one it names, the Weight row is a DOOR to the
  // weigh-in, and a staged Save commits every change in one PATCH. ──────────────────────────────

  type RowId = "goal" | "weight" | "target" | "activity" | "country" | "diet" | "medical";
  interface Draft {
    goal: Goal | null;
    /** The display-units string, typed — converted on save, never stored. */
    target: string;
    activity: ActivityLevel | null;
    country: string | null;
    diet: readonly Diet[];
    medical: readonly MedicalOptionId[];
  }

  function openEditor(): void {
    const ob = content ?? onboardingContentFor(lang);
    const goalOpts = screenOptions(ob, "goal");
    const activityOpts = screenOptions(ob, "activity");
    const dietOpts = screenOptions(ob, "diet");
    const medOpts = screenOptions(ob, "medical");
    const p = me!.profile;
    const imperial = units() === "imperial";

    const { body, close, setPage } = openPanel(you.phone.profileTitle);
    // Nutrition goals is a PAGE of this dialog, not a second one: the content swaps, the × slot
    // becomes a back chevron, and there is one Save at a time (the board: Profile › Nutrition goals).
    let goalsPage = false;
    const backToRows = (): void => { goalsPage = false; setPage(you.phone.profileTitle, null); drawRows(); };
    const targetText = (kg: number | null): string => kg === null ? "" : decimalInputNumbers(lang)(weightDisplayValue(kg, units()));
    const draft: Draft = {
      goal: p.goal,
      target: targetText(p.target_weight_kg),
      activity: p.activity,
      country: p.country,
      diet: dietsOf(p.restrictions),
      medical: medicalOptionsOf(p.restrictions),
    };
    let open: RowId | null = null;
    let countryQuery = "";
    const toggleRow = (id: RowId): void => {
      const countryOpen = open === "country";
      open = open === id ? null : id;
      // A filtered search is state of the open row, not a draft: closing Country starts it clean.
      if (countryOpen) countryQuery = "";
      drawRows();
    };

    // The weigh-in log — for the Weight row's provenance word. The row reads the profile's own
    // weight first; the landed read adds the source, and a weigh-in SAVED over this panel
    // overwrites it — the row must say the new figure, not the fetch's stale one.
    let weights: WeightsResponse | null = null;
    let savedKg: number | null = null;
    void api<WeightsResponse>("/weights?range=all")
      .then((w) => { weights = w; if (!goalsPage) drawRows(); })
      .catch(() => {});

    const latestKg = () => savedKg ?? weights?.latest?.kg ?? p.weight_kg;
    const latest = () => weights?.latest ?? null;
    // A figure saved from this panel is a typed weigh-in — its provenance is "you" now.
    const sourceWord = () => savedKg !== null ? you.phone.sourceYou
      : latest()?.source === "health" ? you.appleHealth : you.phone.sourceYou;

    const rowValue = (id: RowId): string => {
      switch (id) {
        case "goal": return draft.goal !== null ? (goalOpts[draft.goal]?.label ?? draft.goal) : "";
        case "weight": {
          const kg = latestKg();
          if (kg === null) return "";
          return fill(imperial ? you.phone.weightFromLb : you.phone.weightFromKg,
            { w: n(weightDisplayValue(kg, units())), source: sourceWord() });
        }
        case "target": return draft.target === "" ? ""
          : fill(imperial ? you.phone.weightLb : you.phone.weightKg, { w: draft.target });
        case "activity": return draft.activity !== null
          ? fill(you.phone.activityOption, { n: activityOpts[draft.activity]?.label ?? draft.activity })
          : "";
        case "country": return draft.country !== null
          ? draft.country === "other"
            ? screenOptions(ob, "country").other?.label ?? draft.country
            : countryLabel(draft.country as CountryCode, lang)
          : "";
        case "diet": return listConjunction(lang, draft.diet.flatMap((d) => dietOpts[d]?.label ?? []));
        case "medical": return listConjunction(lang,
          draft.medical.map((t) => medOpts[t]?.label ?? t));
      }
    };

    const targetValid = (): boolean => draft.target === "" || Number.isFinite(parseDecimalInput(lang, draft.target));

    const dirty = (): boolean =>
      draft.goal !== p.goal ||
      draft.activity !== p.activity ||
      draft.country !== p.country ||
      draft.target !== targetText(p.target_weight_kg) ||
      draft.diet.join(",") !== dietsOf(p.restrictions).join(",") ||
      draft.medical.join(",") !== medicalOptionsOf(p.restrictions).join(",");

    const notice = el("div", "pnote");
    notice.setAttribute("role", "alert");
    notice.hidden = true;

    const save = el("button", "cta p", you.phone.save) as HTMLButtonElement;
    save.type = "button";

    /** One option line, `sel` when held: a multi-pick row draws the kit's check disc on every
     *  option (`.opt .ck`, filled when held — the phone's `OptionRow multi`), a single-pick row
     *  the boards' accent ✓ on the held one only. */
    const optLine = (label: string, selected: boolean, onPick: () => void, multi: boolean): HTMLElement => {
      const b = el("button", `pickrow${multi ? " opt" : ""}${selected ? " sel" : ""}`) as HTMLButtonElement;
      b.type = "button";
      b.append(el("span", "ot", label));
      if (multi) b.append(el("span", "ck"));
      else if (selected) b.append(el("span", "pck", "✓"));
      // A multi pick is a toggle; a single pick is one radio of its row's group.
      if (multi) b.setAttribute("aria-pressed", String(selected));
      else { b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(selected)); }
      b.addEventListener("click", onPick);
      return b;
    };

    /** An expandable block: the label row, then the option lines while it is the open one. */
    const editBlock = (id: RowId, multi: boolean, options: { value: string; label: string; selected: boolean; onPick: () => void }[], searchable = false): HTMLElement => {
      const box = el("div", "pedit");
      const head = el("button", `prow${open === id ? " open" : ""}`) as HTMLButtonElement;
      head.type = "button";
      head.setAttribute("aria-expanded", String(open === id));
      head.append(el("span", "", youRowLabel(id)), el("b", "num pv", rowValue(id)));
      head.addEventListener("click", () => toggleRow(id));
      box.append(head);
      if (open === id) {
        let field: HTMLInputElement | null = null;
        if (searchable) {
          field = document.createElement("input");
          field.type = "search";
          field.className = "pfield psearch";
          field.value = countryQuery;
          const placeholder = ob.screens.find((s) => s.id === "country")?.asks.country?.placeholder ?? "";
          field.placeholder = placeholder;
          field.setAttribute("aria-label", placeholder);
          const frow = el("div", "pfieldrow");
          frow.append(field);
          box.append(frow);
        }
        const list = el("div", `peditopts${searchable ? " scroll" : ""}`);
        if (!multi) { list.setAttribute("role", "radiogroup"); list.setAttribute("aria-label", youRowLabel(id)); }
        const rows = options.map((o) => ({ o, node: optLine(o.label, o.selected, o.onPick, multi) }));
        let rove: (() => void) | null = null;
        const applyFilter = (): void => {
          if (!field) return;
          countryQuery = field.value;
          for (const { o, node } of rows) {
            node.hidden = !(o.value === "other" || countryQuery.trim() === "" ||
              countryMatches(o.value as CountryCode, lang, field.value));
          }
          rove?.();
        };
        for (const { node } of rows) list.append(node);
        applyFilter();
        field?.addEventListener("input", applyFilter);
        rove = !multi ? radioKeys(list, body) : null;
        box.append(list);
        const held = rows.find(({ o, node }) => o.selected && !node.hidden);
        if (held) requestAnimationFrame(() => {
          list.scrollTop = Math.max(0, held.node.offsetTop - list.offsetTop - list.clientHeight / 2);
        });
      }
      return box;
    };

    const youRowLabel = (id: RowId): string => ({
      goal: you.phone.goalLabel,
      weight: you.weightLabel,
      target: you.phone.targetLabel,
      activity: open === "activity" ? you.phone.activitySection : you.phone.activityLabel,
      country: you.phone.countryRow,
      diet: ob.building.rows.diet,
      medical: you.phone.judgedAgainst,
    })[id];

    function drawRows(): void {
      clear(body);
      if (goalsPage) { drawGoalsPage(body, close); return; }
      // Goal — the onboarding's three, single pick.
      body.append(editBlock("goal", false, screenOptionValues("goal", lang).map((g) => ({
        value: g,
        label: goalOpts[g]?.label ?? g,
        selected: draft.goal === g,
        onPick: () => { draft.goal = g as Goal; drawRows(); },
      }))));

      // Weight — a DOOR, not a field: a weigh-in is a dated history entry, so the row opens the
      // weigh-in panel over this one rather than editing inline (the phone pushes /you/weight).
      const wrow = el("button", "prow") as HTMLButtonElement;
      wrow.type = "button";
      wrow.append(
        el("span", "", you.weightLabel),
        el("b", "num pv", rowValue("weight")),
        kitEl(`<i class="ico i-chevron-right" aria-hidden="true"></i>`),
      );
      wrow.addEventListener("click", () => {
        openWeighIn(me!, (res) => {
          me = res;
          forgetProfile();
          savedKg = res.profile.weight_kg;
          drawRows();
        });
      });
      body.append(wrow);

      // Nutrition goals (#914) — a door to its own panel, like the weigh-in's.
      const grow = el("button", "prow") as HTMLButtonElement;
      grow.type = "button";
      grow.append(
        el("span", "", microGoalsCopyFor(lang).title),
        kitEl(`<i class="ico i-chevron-right" aria-hidden="true"></i>`),
      );
      grow.addEventListener("click", () => {
        goalsPage = true;
        setPage(microGoalsCopyFor(lang).title, backToRows, shellCopyFor(lang).navProfile);
        drawRows();
      });
      body.append(grow);

      // Target — the one typed field, display units in, kg out at the PATCH.
      const tbox = el("div", "pedit");
      const thead = el("button", `prow${open === "target" ? " open" : ""}`) as HTMLButtonElement;
      thead.type = "button";
      thead.setAttribute("aria-expanded", String(open === "target"));
      thead.append(el("span", "", you.phone.targetLabel), el("b", "num pv", rowValue("target")));
      thead.addEventListener("click", () => toggleRow("target"));
      tbox.append(thead);
      if (open === "target") {
        const field = document.createElement("input");
        bindDecimalInput(field, lang);
        field.className = "pfield";
        field.setAttribute("aria-label", you.phone.targetLabel);
        field.value = draft.target;
        field.addEventListener("input", () => { draft.target = field.value; save.disabled = !dirty() || saving || !targetValid(); });
        const frow = el("div", "pfieldrow");
        frow.append(field, el("span", "m", spellUnit(lang, imperial ? "lb" : "kg")));
        tbox.append(frow);
      }
      body.append(tbox);

      // Exercise frequency — the onboarding's levels, single pick.
      body.append(editBlock("activity", false, screenOptionValues("activity", lang).map((a) => ({
        value: a,
        label: fill(you.phone.activityOption, { n: activityOpts[a]?.label ?? a }),
        selected: draft.activity === a,
        onPick: () => { draft.activity = a as ActivityLevel; drawRows(); },
      }))));

      // Country — CLDR's names in the language's own order, filtered because the ISO list is long.
      // The sentinel keeps the content's own voice here too; `countryLabel("other")` is only a key.
      body.append(editBlock("country", false, countryOptions(lang).map((c) => ({
        value: c,
        label: c === "other" ? screenOptions(ob, "country").other?.label ?? c : countryLabel(c, lang),
        selected: draft.country === c,
        onPick: () => { draft.country = c; drawRows(); },
      })), true));

      // Diet — the onboarding's diets, multi-pick; Balanced alone clears the rest.
      // A diet the served content does not label is not offered (the phone's rule too).
      body.append(editBlock("diet", true, screenOptionValues("diet", lang).filter((d) => dietOpts[d]).map((d) => ({
        value: d,
        label: dietOpts[d]!.label,
        selected: draft.diet.includes(d as Diet),
        onPick: () => { draft.diet = toggleDiet(draft.diet, d as Diet); drawRows(); },
      }))));

      // Judged against — the declared caps, multi-pick; "none" is a drawn row that stores [].
      body.append(editBlock("medical", true, medicalOptionValues(ob, lang).map((t) => {
        const on = t === "none" ? draft.medical.length === 0 : draft.medical.includes(t as MedicalOptionId);
        return {
          value: t,
          label: medOpts[t]?.label ?? t,
          selected: on,
          onPick: () => {
            draft.medical = t === "none" ? [] : (on
              ? draft.medical.filter((x) => x !== t)
              : [...draft.medical, t as MedicalOptionId]);
            drawRows();
          },
        };
      })));

      save.disabled = !dirty() || saving || !targetValid();
      body.append(notice, save);
    }

    save.addEventListener("click", async () => {
      if (!dirty() || saving || !targetValid()) return;
      saving = true;
      save.disabled = true;
      const patchBody: Record<string, unknown> = {};
      if (draft.goal !== p.goal) patchBody.goal = draft.goal;
      if (draft.activity !== p.activity) patchBody.activity = draft.activity;
      if (draft.country !== p.country) patchBody.country = draft.country;
      if (draft.target !== targetText(p.target_weight_kg)) {
        patchBody.target_weight_kg = draft.target === "" ? null : weightToKg(units(), parseDecimalInput(lang, draft.target));
      }
      if (draft.diet.join(",") !== dietsOf(p.restrictions).join(",")) patchBody.diet = [...draft.diet];
      const medNow = medicalOptionsOf(p.restrictions);
      if (draft.medical.join(",") !== medNow.join(",")) patchBody.medical = [...draft.medical];
      try {
        const res = await patchProfile(patchBody);
        const prevKcal = me!.targets.kcal;
        me = res;
        forgetProfile();
        close();
        void draw();
        // The board's saved toast — "{w}kg from {source}, saved" naming the weight's provenance,
        // then the plan's move when the save changed it ("{from} → {to}kcal a day").
        const wkg = latestKg();
        const parts: string[] = [];
        if (wkg !== null) {
          parts.push(fill(
            sourceWord() === you.appleHealth
              ? (imperial ? you.phone.savedNoteLb : you.phone.savedNoteKg)
              : (imperial ? you.phone.savedNoteTypedLb : you.phone.savedNoteTypedKg),
            { w: n(weightDisplayValue(wkg, units())), source: sourceWord() },
          ));
        }
        if (res.targets.kcal !== prevKcal) {
          parts.push(fill(you.phone.planRevised, { from: `${kcalNumbers(lang)(prevKcal)}`, to: `${kcalNumbers(lang)(res.targets.kcal)}` }));
        }
        if (patchBody.goal !== undefined && p.target_weight_kg !== null && res.profile.target_weight_kg === null
          && patchBody.target_weight_kg === undefined) parts.push(chatCopyFor(lang).goalEdit.cleared);
        if (parts.length > 0) toast(parts.join(" · "));
      } catch (err) {
        if (err instanceof Unauthenticated) { close(); await render(); return; }
        const r = err instanceof ApiError && err.status === 422 ? err.body as ProfileRejected | null : null;
        const words = r?.reason === "target-weight-below-healthy-bmi" && r.minHealthyKg !== undefined
          ? fill(you.web.belowHealthy, { kg: n(r.minHealthyKg) })
          : (r?.reason === "target-against-goal" && draft.goal !== null && p.weight_kg !== null
            ? checkDirection(draft.goal, p.weight_kg, weightToKg(units(), parseDecimalInput(lang, draft.target)), lang,
              (content ?? onboardingContentFor(lang)).refusals, units())?.line : undefined)
          ?? keptWords(err, you.web.saveFailedBody);
        notice.replaceChildren(el("b", "", you.web.saveFailedTitle), el("span", "t13 m", words));
        notice.hidden = false;
      } finally {
        saving = false;
        save.disabled = !dirty() || !targetValid();
      }
    });

    drawRows();
  }

  // ── Nutrition goals (#914): fibre, sugar and sodium goals — plain numbers to read Home against,
  // not verdicts. Blank = the default; a kidney restriction caps sodium and says so. ──────────────

  function drawGoalsPage(body: HTMLElement, close: () => void): void {
    const C = microGoalsCopyFor(lang);
    const H = homeCopyFor(lang);
    const p = me!.profile;
    const shown = me!.microGoals;
    const rows = [
      { key: "fiber_goal_g", name: H.macros.fibre.name, unit: H.grams, tmpl: C.atLeast, max: MICRO_GOAL_MAX.fiber_g, now: shown.fiber_g, set: p.fiber_goal_g },
      { key: "sugar_goal_g", name: H.macros.sugar.name, unit: H.grams, tmpl: C.atMost, max: MICRO_GOAL_MAX.sugar_g, now: shown.sugar_g, set: p.sugar_goal_g },
      { key: "sodium_goal_mg", name: H.macros.sodium.name, unit: H.milligrams, tmpl: C.atMost, max: MICRO_GOAL_MAX.sodium_mg, now: shown.sodium_mg, set: p.sodium_goal_mg },
    ] as const;
    const draft: Record<string, string> = {};
    body.append(el("div", "lab", C.label));
    for (const r of rows) {
      draft[r.key] = r.set !== null ? String(r.set) : "";
      const line = el("label", "prow");
      const field = document.createElement("input");
      field.type = "number";
      field.step = "1";
      field.min = "1";
      field.max = String(r.max);
      field.inputMode = "numeric";
      field.className = "pfield";
      field.placeholder = String(r.now);
      field.value = draft[r.key]!;
      field.setAttribute("aria-label", `${r.name}, ${fill(r.tmpl, { v: fill(r.unit, { n: n(r.now) }) })}`);
      field.addEventListener("input", () => { draft[r.key] = field.value; save.disabled = !dirty(); });
      // The name over the goal's sentence ("at least 25 g"), which follows what is typed.
      const words = el("span", "t12 m", "");
      const say = (v: number): void => { words.textContent = fill(r.tmpl, { v: fill(r.unit, { n: n(v) }) }); };
      say(r.now);
      field.addEventListener("input", () => { const v = Number(field.value); say(field.value !== "" && v >= 1 ? v : r.now); });
      const name = el("span", "", "");
      name.style.cssText = "flex:1;display:flex;flex-direction:column;gap:2px;text-align:left";
      name.append(el("span", "", r.name), words);
      field.style.cssText = "width:96px;flex:0 0 96px;text-align:right";
      const unit = el("span", "t13 m", fill(r.unit, { n: "" }).trim());
      unit.style.cssText = "flex:0 0 24px;text-align:left";
      line.style.cssText = "display:flex;align-items:center;gap:8px";
      line.append(name, field, unit);
      body.append(line);
      if (r.key === "sodium_goal_mg" && me!.targets.sodium_mg !== undefined) body.append(el("p", "t12 m", C.kidneyNote));
    }
    body.append(el("p", "t12 m", C.foot));

    const dirty = (): boolean => rows.some((r) => draft[r.key] !== (r.set !== null ? String(r.set) : ""));
    const notice = el("div", "pnote");
    notice.setAttribute("role", "alert");
    notice.hidden = true;
    const save = el("button", "cta p", you.phone.save) as HTMLButtonElement;
    save.type = "button";
    save.disabled = true;
    body.append(notice, save);

    save.addEventListener("click", async () => {
      if (!dirty()) return;
      save.disabled = true;
      const patchBody: Record<string, number | null> = {};
      for (const r of rows) {
        if (draft[r.key] !== (r.set !== null ? String(r.set) : "")) patchBody[r.key] = draft[r.key] === "" ? null : Number(draft[r.key]);
      }
      try {
        me = await patchProfile(patchBody);
        forgetProfile();
        close();
        void draw();
      } catch (err) {
        if (err instanceof Unauthenticated) { close(); await render(); return; }
        notice.replaceChildren(el("b", "", you.web.saveFailedTitle), el("span", "t13 m", keptWords(err, you.web.saveFailedBody)));
        notice.hidden = false;
        save.disabled = !dirty();
      }
    });
  }

  // ── The remaining row panels (web/you-basis|account|subscription|delete, #477) — the same
  // panel pattern as the editor and the weigh-in, and the phone's own screens mirrored. ────────

  /** The boards' read-only panel line — the hairline-topped "label · figure" row. */
  const statRow = (label: string, figure: string, plan = false): HTMLElement => {
    const row = el("div", `srow${plan ? " planrow" : ""}`);
    row.append(el("span", "", label), el("b", "num pv", figure));
    return row;
  };

  /** The account board's action line — the .opt row carrying no value; the tap IS the act. */
  const actRow = (label: string, onTap: () => void): HTMLButtonElement => {
    const b = el("button", "opt") as HTMLButtonElement;
    b.type = "button";
    b.append(el("span", "ot", label));
    b.addEventListener("click", onTap);
    return b;
  };

  /** A refused call inside a panel gets the boards' boxed notice — ink title over a muted body. */
  const panelNote = (title: string, words: string): HTMLElement => {
    const n = el("div", "pnote");
    n.setAttribute("role", "alert");
    n.replaceChildren(el("b", "", title), el("span", "t13 m", words));
    return n;
  };

  /**
   * "Your plan": the weight curve, the daily targets, "How we got there" and "Your info", the
   * phone's screen as a panel. What it says is `planScreen`'s; the weight arc is the server's.
   */
  async function openPlan(): Promise<void> {
    const { body } = openPanel(you.planLabel);
    const src = sourcesRow();
    const draw = (projection: PlanProjection | null, pending: boolean): void => renderPlan(body, {
      profile: me!.profile,
      targets: me!.targets,
      basis: me!.basis,
      projection,
      pending,
      content: content ?? onboardingContentFor(lang),
      lang,
      today: new Date(),
    }, src, () => openEditor());
    draw(heldPlanArc(me!), heldPlanArc(me!) === null);
    try {
      // Together, so a weigh-in made elsewhere moves the targets and the curve in one draw.
      const [res, weights] = await Promise.all([api<ProfileResponse>("/profile"), api<WeightsResponse>("/weights?range=all")]);
      if (!body.isConnected) return;
      me = res;
      holdPlanArc(res.profile.user_id, weights.projection);
      draw(weights.projection, false);
    } catch {
      // No answer: what is held stays, and with nothing held the curve's place closes.
      if (body.isConnected) draw(heldPlanArc(me!), false);
    }
  }

  /**
   * The subscription panel (web/you-subscription.html) — STATUS ONLY, and the closing line says
   * where the subscription lives: with Apple, managed in the App Store on the iPhone. The trial
   * card is the trial state — the day off the server's `trialDaysLeft`, the length off the
   * host's plan (`TRIAL_DAYS` the fallback) — then the what-happens rows, "Then"
   * priced off the plan the trial rides on (`productId`), a plan the host never configured
   * drawing no row. "free"/"ended" never open it — their row goes to #/pay — but a live period can
   * end while the panel is up, and the same rows then say so.
   */
  /** The active trial's length off the plan its product id names, `TRIAL_DAYS` the fallback —
      a monthly trial already sold stays honest while it runs even though new trials are Yearly-only. */
  const trialLength = (current: ProfileResponse = me!): number => {
    const e = current.entitlement;
    const yearly = !e.productId || /year/i.test(e.productId);
    return (yearly ? current.paywall?.yearly?.trialDays : current.paywall?.monthly?.trialDays) || TRIAL_DAYS;
  };

  function openSubscription(): void {
    const uid = me!.profile.user_id;
    let stop = (): void => {};
    const { body } = openPanel(you.subscription, () => stop());

    const draw = (current: ProfileResponse): void => {
      const e = current.entitlement;
      const sub = subscriptionState(e);
      // Sent only while a promo code or the referral week is the one grant keeping the account in.
      const bonus = e.bonusUntil ?? null;
      const nodes: HTMLElement[] = [];
      if (sub.kind === "trial") {
        const trialLen = trialLength(current);
        const trialDay = Math.max(1, trialLen - sub.daysLeft);
        const ends = e.expiresAt !== null ? weekdayDayMonthAt(lang, zone, new Date(e.expiresAt)) : null;
        const card = el("div", "card flat");
        card.append(el("span", "lab", you.phone.freeTrialTitle));
        const day = el("div", "row between");
        day.style.marginTop = "6px";
        day.append(el("b", "d d22", fill(you.phone.dayOfTotal, { n: nWhole(trialDay), total: nWhole(trialLen) })));
        if (ends !== null) day.append(el("span", "t13 m", fill(you.phone.untilDate, { date: ends })));
        card.append(day);
        const bar = el("div", "bar");
        const fillEl = el("i", "");
        fillEl.style.width = `${Math.min(100, (trialDay / trialLen) * 100)}%`;
        bar.append(fillEl);
        card.append(bar);
        nodes.push(card, statRow(you.phone.beforeEnds, you.phone.weRemind));
        const yearly = /year/i.test(e.productId ?? "");
        const plan = yearly ? current.paywall?.yearly : current.paywall?.monthly;
        // The web price is the web's: an App Store subscription renews at Apple's own.
        if (plan && e.source !== "app_store") nodes.push(statRow(you.phone.thenLabel, fill(yearly ? pay.pricePerYear : pay.pricePerMonth, { price: plan.price })));
      } else if (bonus !== null) {
        nodes.push(statRow(you.subscription, fill(you.subscriptionUntil, { date: subDate(bonus) })));
      } else if (sub.kind === "until") {
        nodes.push(statRow(you.subscription, fill(you.subscriptionUntil, { date: subDate(sub.date) })));
      } else if (sub.kind === "lifetime") {
        nodes.push(statRow(you.subscription, you.subscriptionLifetime));
      } else if (sub.kind === "ended") {
        nodes.push(statRow(you.subscription,
          sub.date === null ? you.subscriptionEndedNoDate : fill(you.subscriptionEnded, { date: subDate(sub.date) })));
      } else {
        nodes.push(statRow(you.subscription, you.subscriptionFree));
      }
      if (bonus === null && e.active) nodes.push(el("p", "t13 m mnote", subscriptionSourceNote(you, e.source)));
      // The close control is outside `body`, and the panel's own scroll is above both: replacing
      // these rows takes neither away.
      body.replaceChildren(...nodes);
    };
    draw(me!);

    // One return is one read. Its answer draws only while no newer answer has painted, the panel
    // is still open, and it is still the account the panel was opened for; a refused read leaves
    // what is already drawn and does not erase an older answer still on its way.
    let reads = 0;
    let painted = 0;
    stop = onTabReturn(() => {
      if (!body.isConnected) return;
      const mine = ++reads;
      void refreshProfile().then((fresh) => {
        if (mine < painted || !body.isConnected || fresh.profile.user_id !== uid) return;
        painted = mine;
        me = fresh;
        draw(fresh);
        updateSubscriptionRow();
      }).catch(() => {});
    });
  }

  /**
   * The delete confirm (web/you-delete.html) — the narrow card OVER the account panel: the
   * question, what goes, Keep it | Delete. Erasure is the server's act — `DELETE /v1/account`
   * answers first, and only then does the local teardown run; a refused call keeps the sheet
   * up, its failure said in the card, for a retry or a Keep it.
   */
  function openDelete(): void {
    const { card, close } = openDialog(you.phone.deleteTitle);
    const keep = el("button", "cta p", you.phone.keepIt) as HTMLButtonElement;
    const del = el("button", "cta s bad", you.phone.deleteConfirm) as HTMLButtonElement;
    keep.type = "button";
    del.type = "button";
    const notice = panelNote("", "");
    notice.hidden = true;
    const row = el("div", "row dlgbtns");
    row.append(keep, del);
    card.append(el("b", "d d22", you.phone.deleteTitle), el("p", "m", you.phone.deleteBody), notice, row);
    keep.addEventListener("click", close);
    // Focus the SAFE button — a blind Enter after the card opens must never erase an account.
    keep.focus();
    let busy = false;
    del.addEventListener("click", () => {
      if (busy) return;
      busy = true;
      keep.disabled = del.disabled = true;
      void (async () => {
        try {
          await api("/account", { method: "DELETE" });
          analytics.capture("account_deleted");
        } catch (err) {
          if (err instanceof Unauthenticated) { closeAllPanels(); await render(); return; }
          console.error(err);
          busy = false;
          keep.disabled = del.disabled = false;
          notice.replaceChildren(el("b", "", you.web.deleteFailedTitle), el("span", "t13 m", keptWords(err, you.web.deleteFailedBody)));
          notice.hidden = false;
          return;
        }
        await leave();
      })();
    });
  }

  /**
   * The account panel (web/you-account.html) — the provider this browser is signed in with, the
   * two sign-outs, and "Delete everything", whose confirm stacks over this panel. For an
   * ANONYMOUS account — a paired browser on an unsigned phone account, a /start flow nobody
   * finished — no provider names it and a sign-out orphans it, so the one row offers the way
   * IN (to /start/signup), the phone's own guard on the same screen.
   */
  function openAccount(ids: IdentitiesResponse | null, providers: string[]): void {
    const anonymous = ids !== null && providers.length === 0;
    const { body, close } = openPanel(you.account);
    const notice = panelNote("", "");
    notice.hidden = true;
    if (anonymous) {
      // A LINK, not a fetch: the sign-up is the server-rendered flow whose provider attaches to
      // this account. `/start` itself resumes the anonymous walk now, so the row must name it.
      // The row keeps the board's opt shape.
      const offer = el("a", "opt acc") as HTMLAnchorElement;
      offer.href = "/start/signup";
      offer.append(el("span", "ot", signupCopyFor(lang).saveDiary));
      body.append(offer);
    } else {
      body.append(statRow(you.phone.signedInWith, listConjunction(lang, providers)));
      body.append(actRow(you.web.signOutBrowser, () => { analytics.capture("signed_out", { everywhere: false }); close(); void leave(); }));
      const everywhere = actRow(you.phone.signOutEverywhere, () => {
        everywhere.disabled = true;
        void api("/auth/signout/all", { method: "POST" })
          .then(() => { analytics.capture("signed_out", { everywhere: true }); return leave(); })
          .catch(async (err: unknown) => {
            everywhere.disabled = false;
            if (err instanceof Unauthenticated) { closeAllPanels(); await render(); return; }
            console.error(err);
            notice.replaceChildren(el("b", "", you.web.signOutFailedTitle), el("span", "t13 m", keptWords(err, you.web.signOutFailedBody)));
            notice.hidden = false;
          });
      });
      body.append(everywhere, notice);
    }
    const del = el("button", "cta g bad", you.phone.deleteEverything) as HTMLButtonElement;
    del.type = "button";
    del.addEventListener("click", () => openDelete());
    body.append(del);
  }

  // ── Workouts (#4960): after Your daily goal, read only. A failed read draws no section.
  const workoutsCard = async (): Promise<HTMLElement | null> => {
    let model: ReturnType<typeof profileWorkouts>;
    try {
      model = profileWorkouts(await recentWorkoutDays(), lang, zone, today);
    } catch {
      return null;
    }
    const card = el("a", "card uwk") as HTMLAnchorElement;
    card.href = "#/you/workouts";
    const head = el("div", "uwh");
    head.append(el("span", "lab", healthLabel("workouts", lang)), kitEl(ico("chevron-right")));
    card.append(head);
    if (model.state === "unsent") {
      card.append(el("div", "uwr t13 m", model.title));
      return card;
    }
    const figure = el("div", "uwr");
    figure.append(el("span", "d d22 num", String(model.total)), el("span", "t13 m", model.unit));
    const last = el("div", "uwr");
    last.append(kitEl(workoutIconSvg(model.kind, 16)), el("b", "", model.last), el("span", "t13 m", model.when));
    card.append(figure, last);
    return card;
  };

  // ── The two columns — the left is the board's order; the right is the flat rows. ────────────

  const cols = el("div", "ygrid");
  const leftCol = el("div", "wcol");
  const rightCol = el("div", "wcol");
  cols.append(leftCol, rightCol);
  if (mode === "settings") {
    // The sub-screen shape (milestones.ts): back arrow, centred title, no bar pair.
    frame.bar.classList.remove("youwr");
    cal.remove();
    wrap.classList.add("yset");
    const top = el("div", "ytop");
    const back = el("a", "ib") as HTMLAnchorElement;
    back.href = "#/you";
    back.setAttribute("aria-label", shellCopyFor(lang).navProfile);
    back.append(kitEl(ico("chevron-left")));
    top.append(back, el("h1", "d d22", COPY.settings), el("span", "ib ghost"));
    wrap.append(top, cols);
  } else wrap.append(strip, cols);

  async function draw(): Promise<void> {
    const mine = ++drawing;
    // EVERY READ DEGRADES ALONE: one refused fetch must not blank the surface — a card that can
    // still answer does, and the notice under the columns says what did not.
    const assistantsRead = mode === "settings" ? assistantsCard(lang, zone, me!) : null;
    const ids = await api<IdentitiesResponse>("/auth/identities").catch(() => null);
    // The option labels are read once — a language change reloads the page rather than refetching.
    if (content === null) {
      const res = await api<OnboardingContentResponse>(`/onboarding?lang=${lang}`).catch(() => null);
      content = res?.content ?? null;
    }
    if (mine !== drawing) return;

    const rn = noticeFor();
    // Signing OUT an account no provider names — anonymous — would orphan it, so the card is
    // not drawn for one (the same guard the account panel runs). An unanswered read is not
    // anonymity: `ids` null keeps the card up.
    const anonymous = ids !== null
      && !(ids.identities ?? []).some((i) => signsIn(i.provider) && i.provider !== "device");
    if (mode === "settings") {
      // The one read that is waited on for a bounded time: the rows must not hang on a card.
      const late = new Promise<null>((done) => setTimeout(done, ASSISTANTS_WAIT_MS, null));
      const assistants = await Promise.race([assistantsRead, late]);
      if (mine !== drawing) return;
      clear(leftCol).append(...(assistants ? [assistants] : []), rowsCard(ids, rn), ...(anonymous ? [] : [signOutCard()]), rn.notice);
      return;
    }
    // The Workouts read fills its own place when it lands: the column never waits for it.
    const workoutsAt = el("div", "");
    workoutsAt.hidden = true;
    clear(leftCol).append(identityCard(), planCard(), goalPrefsCard(me!, (res) => { me = res; }), workoutsAt);
    void workoutsCard().then((card) => { if (card) workoutsAt.replaceWith(card); });
    const refer = anonymous ? null : referralCard();
    clear(rightCol).append(...(refer ? [refer] : []), rowsCard(ids, rn), rn.notice);
  }

  await draw();
  return wrap;
}
