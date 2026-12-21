// The meal detail — `#/meal/:id`, Register P's W6 (#93).
//
// THE BOARD IS MASTER-DETAIL (web/meal.html): the day's meals stay in a column on the left while
// the card on the right carries the photo edge to edge beside the sheet — name and kcal, the
// three macro tiles, the computed health-score row, the ingredients with their own kcal, the
// verdict dots, and the one fix. From web/meal-delete.html (design-pro, on the issue) the card
// takes its header row: X on the left, the meal's day and time in the middle, the "…" menu on the
// right; X or Esc returns to the diary (`#/`), and the menu is the phone's (meal-menu.html): Edit,
// Re-read the photo, Move to yesterday, Delete — which asks first, over the master-detail.
//
// THE EDIT IS CAL AI'S LAYOUT, not a chat (#188, Kirill 21:58). "Correct this meal" and the
// menu's Edit open `web/meal-fix.html` — a PANEL over this detail: one field, an example, Update,
// which sends the sentence as the correction turn (the contract's `focusMealId`, unchanged) and
// returns here recomputed (ieat-app#1374 — no change line).
// An ingredient row opens `web/meal-ingredient.html` — grams, the item's and the meal's kcal live, a bin that
// removes it, Done — a `PATCH /v1/meals/:id`, the same write the first-meal editor sends. Other
// surfaces deep-link in: `#/meal/<id>?fix` opens the fix panel, `#/meal/<id>?item=<n>` the
// ingredient's. The score row opens `web/meal-score.html`, and a deleted, moved-away or foreign
// id resolves to the gone state — the server scopes the read, so "another user's meal" and "no
// meal" are the same answer and the same panel.

import { MAX_MEAL_PORTIONS, MEAL_CARD_TEXT_MAX, cleanMealCardText } from "../../shared/contract.ts";
import type { FoodSearchResponse } from "@eait/shared/contract";
import { dateMinus, isCalendarDate, localDate, localTime, weekStart } from "../../shared/dates.ts";
import { UNIT_KCAL, countText, kcalNumbers, numbers, spellUnit, wholeNumbers } from "../../shared/lang.ts";
import { itemEditRequest, mealEditParams, previewKcal, scaledItem } from "../../shared/meal-edit.ts";
import { formatMealShareText } from "../../shared/meal-share.ts";
import { mealPortionAmount, mealPortionBases, mealPortionBasisText, mealPortionCount, type MealPortionBasis } from "../../shared/meal-portions.ts";
import { mealCopyFor } from "../../shared/app/meal-copy.ts";
import { mealCardCopyFor, shareCardSupported } from "../../shared/app/meal-card-copy.ts";
import { milestonesCopyFor } from "../../shared/app/milestones-copy.ts";
import { shellCopyFor } from "../../shared/app/shell-copy.ts";
import { ingredientSourceCard } from "../../shared/app/ingredient-source.ts";
import { updateCopyFor } from "../../shared/app/update-copy.ts";
import { chatScreenCopyFor } from "../../shared/app/chat-copy.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { scoreFactorLabel, scoresAppCopy } from "../../shared/app/scores-copy.ts";
import type { ScorePart } from "../../shared/scores.ts";
import type { MealItem, MealRecord } from "@eait/shared";
import type { DayResponse, DaysResponse } from "@eait/shared/contract";
import type { MealRedated } from "../../shared/results.ts";
import { api, apiBlob } from "../api.ts";
import { fillCopy as fill } from "../copy.ts";
import {
  enqueueUpdate, inPlace, jobFor, queueJobRow, takeSentGrams, takeSentNote, updateBannerEl,
  updateFor, watchJobs, type Job,
} from "../queue.ts";
import { esc, ico, tagx } from "../../shared/ui/kit.ts";
import type { IconName } from "../../shared/ui/icons.ts";
import {
  blobSrc, fitHero, ingredientEl, kitEl, mcardEl, mealRowEl, photoHeroEl, scorePartEl, scoreRowEl,
  verdictListEl,
} from "../kit.ts";
import {
  COPY, DAYS, MEAL, MEAL_CARD, clear, dayPickerButton, dayText, el, findMeal, lang, names, profile,
  setRedraw, takeTurn, type Frame,
  sourcesRow,
} from "../shell.ts";
import * as analytics from "../analytics.ts";
import { portionsSession } from "../portions-session.ts";
import { toast } from "../panel.ts";

// The screen the meal was opened from — Update closes back to it, where the row carries the progress.
let cameFrom = "#/";
addEventListener("hashchange", (e) => {
  const old = new URL(e.oldURL).hash;
  // `#/sources` is opened FROM a meal (#4013): coming back from it is not a new origin.
  if (!old.startsWith("#/meal/") && old !== "#/sources") cameFrom = old || "#/";
});

export async function mealScreen(frame: Frame): Promise<HTMLElement> {
  const mc = mealCopyFor(lang);
  const cc = chatScreenCopyFor(lang);
  const sc = scoresAppCopy(lang);
  const me = frame.me ?? await profile().catch(() => null);
  const uid = me?.profile.user_id ?? null;
  const zone = me?.timezone ?? "UTC";
  const n = wholeNumbers(lang);
  const kn = kcalNumbers(lang);
  const num = numbers(lang);

  // THE ROUTE: `#/meal/<id>` on its own, or `#/meal/<id>?d=<YYYY-MM-DD>` — the day its row was on,
  // so the left column opens on the right diary and a bare id is looked up (`findMeal` walks the
  // logged days back through the window). `?fix`, `?item=<n>` and `?score` are the deep links the
  // OTHER surfaces take into the overlays (#188, #1472) — consumed once, then stripped so a
  // redraw does not reopen them.
  const [path, query] = location.hash.split("?");
  const id = decodeURIComponent((path ?? "").replace(/^#\/meal\//, ""));
  const params = new URLSearchParams(query ?? "");
  const asked = params.get("d");
  let viewing: string | undefined = asked !== null && isCalendarDate(asked) ? asked : undefined;
  const { fix: askedFix, item: askedItem } = mealEditParams(query ?? "");
  let pending: "fix" | "score" | number | null =
    askedFix ? "fix" : params.has("score") ? "score" : askedItem;

  // Relative day names for the meta line and header ("Today · 13:05"), the date in full for the
  // diary's own label — the boards write "Thursday 24 September" over the list.
  const today = localDate(zone);
  const dateText = dayText;
  const dayName = (d: string): string =>
    d === today ? COPY.today : d === dateMinus(today, 1) ? COPY.yesterday : dateText(d);
  const mealTime = (m: MealRecord): string => localTime(m.logged_zone ?? zone, new Date(m.ts));
  const meta = (m: MealRecord): string =>
    fill(mc.sheetWhen, { day: dayName(m.date), time: mealTime(m) });

  // The portions switch is display state, never a write: the stored meal stays the one portion the
  // diary logged. Whole and per-100g are views of it through `meal-portions.ts`; the write path is
  // only the stepper's `{ portions }` PATCH, where the server rescales and recomputes verdicts.
  const portionsEdit = portionsSession((meal, portions) => enqueueUpdate(meal, { kind: "ingredients", edit: { portions } }));
  const basisSelections = new Map<string, MealPortionBasis>();
  const portionBasis = (meal: MealRecord): MealPortionBasis => {
    if (mealPortionCount(meal) <= 1) return "portion";
    const options = mealPortionBases(meal);
    const asked = basisSelections.get(meal.id) ?? "portion";
    return options.includes(asked) ? asked : "portion";
  };
  const shareFigures = (meal: MealRecord): { kcal: number; protein_g: number; carbs_g: number; fat_g: number; basis: MealPortionBasis } => {
    const basis = portionBasis(meal);
    return {
      basis,
      kcal: mealPortionAmount(meal, meal.kcal, basis),
      protein_g: mealPortionAmount(meal, meal.protein_g, basis),
      carbs_g: mealPortionAmount(meal, meal.carbs_g, basis),
      fat_g: mealPortionAmount(meal, meal.fat_g, basis),
    };
  };
  const shareTextFor = (meal: MealRecord, withKcal = true): string => {
    const figures = shareFigures(meal);
    return formatMealShareText({
      name: names(meal.items), kcal: withKcal ? figures.kcal : undefined, protein_g: figures.protein_g,
      fat_g: figures.fat_g, carbs_g: figures.carbs_g, link: me?.referral?.link,
      ...(mealPortionCount(meal) > 1 ? { basis: mealPortionBasisText(meal, figures.basis, lang) } : {}),
    }, lang);
  };

  const wrap = el("section", "mdetail");
  const left = el("div", "wcol");
  const right = el("div", "wcol");
  wrap.append(left, right);
  const notice = el("p", "notice");
  notice.setAttribute("role", "alert");
  notice.hidden = true;
  const tell = (words: string | null): void => {
    notice.textContent = words ?? "";
    notice.hidden = words === null;
  };

  // One overlay at a time — the delete dialog, the score breakdown, a fix panel. `overlay` is
  // what Esc and a scrim tap close. Focus moves INTO a panel on open and back to whatever opened
  // it on close — a keyboard path has to end where it started.
  let overlay: HTMLElement | null = null;
  let restoreFocus: Element | null = null;
  // The open ⋯ menu's closer (#172): Esc takes it before it takes the screen — a menu up is a
  // popup, not a page, and the order here is overlay → menu → diary.
  let closeMenu: (() => void) | null = null;
  const closeOverlay = (): void => {
    overlay?.remove(); overlay = null;
    if (restoreFocus instanceof HTMLElement && restoreFocus.isConnected &&
        restoreFocus.closest("[hidden]") === null) restoreFocus.focus();
    restoreFocus = null;
  };
  const openOverlay = (node: HTMLElement, focus?: HTMLElement): void => {
    closeOverlay();
    restoreFocus = document.activeElement;
    wrap.append(node); overlay = node;
    focus?.focus();
  };
  const openPanel = (p: { node: HTMLElement; focus: HTMLElement }): void => {
    openOverlay(p.node, p.focus);
    // A value put back for the user is edited from its end; the panel may open before the page is attached.
    if (p.focus instanceof HTMLInputElement || p.focus instanceof HTMLTextAreaElement) {
      const field = p.focus;
      requestAnimationFrame(() => { field.focus(); field.setSelectionRange(field.value.length, field.value.length); });
    }
  };

  // The photo bytes arrive under the bearer, so they cannot be an <img>'s URL — and the CSP
  // refuses both a blob: src and a fetch OF a blob: URL, so `blobSrc`'s data URL is the one form
  // `img-src` already allows, and it needs no revocation.
  const photoUrl = async (mealId: string, index: number): Promise<string | null> =>
    await apiBlob(`${MEAL(mealId)}/photos/${index}`).then(blobSrc).catch(() => null);

  // X returns to the day the picker left open — the diary lands where it was looking.
  const closeToDiary = (): void => {
    location.hash = viewing !== undefined && viewing !== today ? `#/?d=${encodeURIComponent(viewing)}` : "#/";
  };
  document.addEventListener("keydown", function onKey(e) {
    if (!wrap.isConnected) { document.removeEventListener("keydown", onKey); return; }
    if (e.key !== "Escape") return;
    if (overlay !== null) closeOverlay();
    else if (closeMenu !== null) closeMenu();
    else closeToDiary();
  });

  const iconButton = (icon: IconName, label: string): HTMLButtonElement => {
    const b = el("button", "ib") as HTMLButtonElement;
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.append(kitEl(ico(icon)));
    return b;
  };

  const goneCard = (): HTMLElement => {
    const card = el("div", "card mgone");
    card.append(el("b", "d d22", mc.webGoneTitle), el("p", "t13 m", mc.webGoneBody));
    const back = el("a", "cta s", mc.webGoneBack) as HTMLAnchorElement;
    back.href = "#/";
    card.append(back);
    return card;
  };

  /** The score's breakdown overlay (`web/meal-score.html`): the base row, then each part. */
  const scoreOverlay = (meal: MealRecord, day: DayResponse): HTMLElement => {
    const hs = meal.healthScore!;
    const scrim = el("div", "mscrim");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) closeOverlay(); });
    const dlg = el("div", "card mscore rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", sc.mealTitle);
    const head = kitEl(`<div class="row between"><b class="d d22">${esc(sc.mealTitle)}</b>` +
      `<b class="d d28 num">${esc(fill(sc.outOf, { n: n(hs.score) }))}</b></div>`);
    dlg.append(head, el("p", "t13 m mnote", sc.method));
    dlg.append(sourcesRow());
    dlg.append(scorePartEl({ name: sc.startRow, points: n(hs.base) }));
    const pts = (p: number): string => (p > 0 ? `+${n(p)}` : p < 0 ? `−${n(-p)}` : "0");
    const measure = (p: ScorePart): string => {
      if (p.density === null) return sc.notRead;
      switch (p.factor) {
        case "protein": case "sugar":
          return fill(sc.partPctOfKcal, { n: n(p.density) });
        case "fibre":
          return fill(sc.partGPer100Kcal, { n: num(p.density) });
        case "salt":
          return p.limit === "kidneys" && day.targets.sodium_mg !== undefined
            ? fill(sc.partOfTargetMg, { n: n(meal.sodium_mg), target: n(day.targets.sodium_mg) })
            : fill(sc.partMgSodiumPer100Kcal, { n: n(p.density) });
        case "satfat":
          return p.limit === "ldl" && day.targets.satfat_g !== undefined
            ? fill(sc.partOfTargetG, { n: n(meal.satfat_g), target: n(day.targets.satfat_g) })
            : fill(sc.partPctOfKcal, { n: n(p.density) });
      }
    };
    for (const p of hs.parts) {
      dlg.append(scorePartEl({
        name: scoreFactorLabel(p.factor, lang),
        measure: measure(p),
        ...(p.limit !== undefined ? { limit: sc.limits[p.limit] } : {}),
        points: pts(p.points),
      }));
    }
    const done = kitEl(`<button type="button" class="cta p">${esc(mc.phoneDone)}</button>`);
    done.addEventListener("click", closeOverlay);
    dlg.append(done);
    scrim.append(dlg);
    return scrim;
  };

  const deleteDialog = (meal: MealRecord): HTMLElement => {
    const scrim = el("div", "mscrim hard");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) closeOverlay(); });
    const dlg = el("div", "card rise mdel");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", mc.deleteTitle);
    dlg.append(el("div", "d d22", mc.deleteTitle), el("p", "t13 m", mc.deleteBody));
    const buttons = kitEl(`<div class="row mrow">` +
      `<button type="button" class="cta s">${esc(mc.cancelCta)}</button>` +
      `<button type="button" class="cta danger">${esc(mc.deleteCta)}</button></div>`);
    const [cancel, del] = [...buttons.querySelectorAll("button")] as HTMLButtonElement[];
    cancel!.addEventListener("click", closeOverlay);
    del!.addEventListener("click", () => {
      closeOverlay();
      turn(async () => {
        await api(`${MEAL(meal.id)}`, { method: "DELETE" });
        analytics.capture("meal_deleted", { result: "deleted" });
        closeToDiary();
      });
    });
    dlg.append(buttons);
    scrim.append(dlg);
    return scrim;
  };

  /**
   * `web/meal-fix.html` (#188): X, the sparkle and "Correct this meal", the meal named beside its
   * thumb, the one field ("Say what was wrong" — `composeHint`), the example card, Update. Update
   * sends the sentence as the correction turn — `focusMealId`, the contract unchanged — and the
   * recomputed answer is what the detail re-reads behind the closing panel.
   */
  const fixPanel = (meal: MealRecord): { node: HTMLElement; focus: HTMLElement } => {
    const scrim = el("div", "mscrim");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) closeOverlay(); });
    const dlg = el("div", "card mfix rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", mc.webCorrect);
    const close = iconButton("x", mc.cancelCta);
    close.addEventListener("click", closeOverlay);
    const xrow = el("div", "row");
    xrow.append(close);
    dlg.append(xrow);
    const title = el("div", "row fixtitle");
    title.append(kitEl(ico("sparkle")), el("b", "d d28", mc.webCorrect));
    const named = el("div", "row fixmeal");
    const thumb = el("span", "fixthumb");
    if ((meal.photos ?? 0) > 0) {
      const img = el("img", "") as HTMLImageElement;
      img.alt = "";
      void photoUrl(meal.id, 0).then((src) => { if (src !== null && img.isConnected) img.src = src; });
      thumb.append(img);
    } else {
      thumb.classList.add("chat");
      thumb.append(kitEl(ico("chat")));
    }
    named.append(thumb, el("span", "t13 m",
      // `phoneFixMeal` — "{name} · {kcal} · {time}", the {kcal} spelled with its unit.
      fill(mc.phoneFixMeal, {
        name: names(meal.items), kcal: `${kn(meal.kcal)}${UNIT_KCAL[lang]}`, time: mealTime(meal),
      })));
    if (meal.label) {
      // A LABEL MEAL'S CORRECTION IS ITS SERVINGS (ieat-app#2087, `phone/pw1-label-servings.html`):
      // per serving as the panel printed it, the stepper (by halves), the totals those make. The
      // numbers are `stored / stored servings × n` — shown only; Update sends `{ servings }` ALONE
      // and the server scales, recomputes the verdicts and the day (none drawn here: they would
      // describe a total that is not stored yet).
      const stored = meal.label.servings;
      const per = (v: number): number => v / stored;
      const macros = (k: number): string => fill(mc.servingsMacros, {
        protein: fill(mc.phoneGrams, { n: n(Math.round(per(meal.protein_g) * k)) }),
        carbs: fill(mc.phoneGrams, { n: n(Math.round(per(meal.carbs_g) * k)) }),
        fat: fill(mc.phoneGrams, { n: n(Math.round(per(meal.fat_g) * k)) }),
      });
      const kcalOf = (k: number): string => `${kn(Math.round(per(meal.kcal) * k))}${UNIT_KCAL[lang]}`;
      // The contract's `MAX_LABEL_SERVINGS`, spelled here because the bundle may not value-import it;
      // the server refuses above it, so a drift is a refused Update, never a wrong number.
      const MAX_SERVINGS = 20;
      let servings = stored;
      const count = el("b", "num svnum", num(servings));
      const totals = el("b", "num d d28");
      const totalMacros = el("span", "t13 m");
      const update = el("button", "cta p", mc.phoneUpdate) as HTMLButtonElement;
      update.type = "button";
      const sync = (): void => {
        count.textContent = num(servings);
        totals.textContent = kcalOf(servings);
        totalMacros.textContent = macros(servings);
        update.disabled = servings === stored;
      };
      const stepper = (label: string, glyph: string, by: number): HTMLButtonElement => {
        const b = el("button", "svbtn", glyph) as HTMLButtonElement;
        b.type = "button";
        b.setAttribute("aria-label", label);
        b.addEventListener("click", () => {
          servings = Math.min(MAX_SERVINGS, Math.max(0.5, servings + by));
          sync();
        });
        return b;
      };
      const fewer = stepper(mc.servingsFewer, "−", -0.5);
      const more = stepper(mc.servingsMore, "+", 0.5);
      const row = el("div", "row svrow");
      row.append(el("span", "svlab", mc.servingsLabel), fewer, count, more);
      const sum = el("div", "row svtotals");
      sum.append(totals, totalMacros);
      const cancel = el("button", "cta s", mc.cancelCta) as HTMLButtonElement;
      cancel.type = "button";
      cancel.addEventListener("click", closeOverlay);
      update.addEventListener("click", () => {
        enqueueUpdate(meal, { kind: "ingredients", edit: { servings } });
        closeOverlay();
        location.hash = cameFrom;
      });
      const actions = el("div", "row svactions");
      actions.append(cancel, update);
      sync();
      dlg.append(title, named,
        el("span", "t13 m", fill(mc.servingsPerServing, { kcal: kcalOf(1), macros: macros(1) })),
        row, sum, actions);
      scrim.append(dlg);
      return { node: scrim, focus: more };
    }
    const field = el("textarea", "fixfield") as HTMLTextAreaElement;
    field.placeholder = mc.composeHint;
    field.value = takeSentNote(meal.id);
    // The board's "<b>For example:</b> …" — the lead is its own key, never a slice of the sentence.
    const example = el("div", "card flat fixex");
    example.append(el("b", "", mc.phoneFixExampleLead), ` ${mc.phoneFixExample}`);
    const update = el("button", "cta p", mc.phoneUpdate) as HTMLButtonElement;
    update.type = "button";
    update.disabled = field.value.trim() === "";
    field.addEventListener("input", () => { update.disabled = field.value.trim() === ""; });
    update.addEventListener("click", () => {
      const text = field.value.trim();
      if (text === "") return;
      // The correction runs as a job (#1347): the meal's row and this screen show it updating.
      enqueueUpdate(meal, { kind: "note", text });
      closeOverlay();
      location.hash = cameFrom;
    });
    dlg.append(title, named, field, example, update);
    scrim.append(dlg);
    return { node: scrim, focus: field };
  };

  /**
   * `web/meal-ingredient.html` (#188): the name, the meal it belongs to, the amount in grams with
   * "was" under it, the item's kcal live off its own density, this meal's stored total and
   * verdicts. The bin PATCHes the item off the meal at once; Done PATCHes the grams —
   * `itemEditRequest` names the one item and a Done that moved nothing writes nothing.
   */
  const ingredientPanel = (meal: MealRecord, index: number): { node: HTMLElement; focus: HTMLElement } => {
    const item = meal.items[index]!;
    const scrim = el("div", "mscrim");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) closeOverlay(); });
    const dlg = el("div", "card ming rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", mc.phoneIngredientTitle);

    const head = el("div", "row between");
    const close = iconButton("x", mc.cancelCta);
    close.addEventListener("click", closeOverlay);
    const bin = iconButton("trash", mc.phoneRemoveIngredient);
    head.append(close, el("span", "d d17", mc.phoneIngredientTitle), bin);
    // The name is the way to change what the item IS (ieat-app#2192): a catalog search in place, a
    // pick is one PATCH `{ swap }` at the item's own grams — no model.
    const nameBtn = el("button", "d d28 ingname", item.name) as HTMLButtonElement;
    nameBtn.type = "button";
    nameBtn.setAttribute("aria-label", `${mc.phoneSwapAction}: ${item.name}`);
    const swapBox = el("div", "ingswap");
    swapBox.hidden = true;
    dlg.append(head, nameBtn, swapBox,
      el("span", "t13 m", fill(mc.phoneSheetMeal, { meal: names(meal.items), time: mealTime(meal) })));
    nameBtn.addEventListener("click", () => {
      if (!swapBox.hidden) { swapBox.hidden = true; return; }
      swapBox.hidden = false;
      const field = el("input", "fs-input") as HTMLInputElement;
      field.type = "search";
      field.placeholder = mc.phoneSwapSearch;
      field.setAttribute("aria-label", mc.phoneSwapSearch);
      const list = el("div", "ingswaplist");
      const hint = el("span", "t12 m", fill(mc.phoneSwapKeeps, { grams: fill(mc.phoneGrams, { n: n(item.grams) }) }));
      swapBox.replaceChildren(field, list, hint);
      field.focus();
      let seq = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const run = async (q: string): Promise<void> => {
        const mine = ++seq;
        if (q === "") { list.replaceChildren(); return; }
        try {
          const r = await api<FoodSearchResponse>(`/foods?q=${encodeURIComponent(q)}&limit=10`);
          if (mine !== seq) return;
          list.replaceChildren(...(r.foods.length === 0 ? [el("p", "t13 m", mc.phoneSwapNone)] : r.foods.map((f) => {
            const row = el("button", "row between ingswaprow") as HTMLButtonElement;
            row.type = "button";
            row.append(el("span", "", f.name));
            if (f.kcal_per_100g !== null) {
              row.append(el("span", "t13 m num",
                `${kn(Math.round(f.kcal_per_100g))}${UNIT_KCAL[lang]} / ${fill(mc.phoneGrams, { n: n(100) })}`));
            }
            row.addEventListener("click", () => {
              enqueueUpdate(meal, { kind: "ingredients", edit: { swap: { index, ref: f.id, name: item.name } } });
              closeOverlay();
            });
            return row;
          })));
        } catch {
          if (mine === seq) list.replaceChildren(el("p", "t13 m", mc.phoneSwapFailed));
        }
      };
      field.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(() => { void run(field.value.trim()); }, 250);
      });
    });

    // The amount is the pill itself: the figure editable in place, the pen the affordance. The
    // input holds RAW digits — a grouped display string ("1,500") would not parse back.
    const grams = el("input", "amtin num") as HTMLInputElement;
    grams.type = "text";
    grams.inputMode = "decimal";
    const sent = takeSentGrams(meal.id, index);
    grams.value = sent ?? `${item.grams}`;
    grams.setAttribute("aria-label", mc.phoneAmount);
    const size = (): void => { grams.style.width = `${Math.max(2, grams.value.length)}ch`; };
    size();
    const pill = el("label", "amtpill");
    pill.append(grams, document.createTextNode(`${spellUnit(lang, "g")}`), kitEl(ico("pencil")));
    const amountRow = el("div", "row between");
    amountRow.append(el("span", "amlab", mc.phoneAmount), pill);
    // The "was" figures the board draws once the field moves off the stored value — under the
    // amount row and beside the live kcal. Hidden until then: "was 150g" under an untouched
    // "150g" is the duplication ieat-app#1019 removed.
    const wasG = el("span", "t12 m ingwas",
      fill(mc.phoneWasAmount, { amount: fill(mc.phoneGrams, { n: n(item.grams) }) }));
    wasG.hidden = true;
    dlg.append(amountRow, wasG);
    if (sent !== null) dlg.append(el("span", "t13 m", fill(mc.phoneIngredientKept, { grams: fill(mc.phoneGrams, { n: sent }) })));

    // Calories, live off the item's own density; "was" keeps the figure the edit started from. An
    // item that reports no kcal draws no card — the preview has nothing to scale.
    const kcalNow = el("b", "d d28 num", item.kcal !== undefined ? kn(item.kcal) : "");
    let wasK: HTMLElement | null = null;
    if (item.kcal !== undefined) {
      const kcalLeft = el("div", "");
      const kcalRow = el("div", "row ingkrow");
      kcalRow.append(kitEl(ico("kcal")), kcalNow);
      kcalLeft.append(el("span", "t12 m", cc.macroLabels.kcal), kcalRow);
      wasK = el("span", "t13 m num", fill(mc.phoneWasAmount, { amount: `${kn(item.kcal)}` }));
      wasK.hidden = true;
      const kcalCard = el("div", "card row between ingkcal");
      kcalCard.append(kcalLeft, wasK);
      dlg.append(kcalCard);
    }

    // Where the numbers come from (ieat-app #1954): the item's own `ref`/`food`, drawn as stored —
    // the server recomputes on a grams edit and the card shows what comes back.
    const src = ingredientSourceCard(item, lang);
    const srcCard = el("div", "card ingsrc");
    srcCard.append(el("span", "t12 m", src.label));
    if (src.row !== undefined) {
      const who = el("div", "");
      who.append(el("b", "ingsrcrow", src.row));
      if (src.table !== undefined) who.append(el("div", "t13 m", src.table));
      for (const credit of src.credits) who.append(el("div", "t12 m ingsrccredit", credit));
      srcCard.append(who, el("div", "hr"));
    }
    for (const fig of src.figures) {
      const block = el("div", "");
      block.append(el("span", "t12 m", fig.label));
      const cols = el("div", "row ingsrccols");
      for (const c of fig.columns) {
        const col = el("div", "");
        col.append(el("b", "num", c.value), el("div", "t12 m", c.caption));
        cols.append(col);
      }
      block.append(cols);
      srcCard.append(block);
    }
    dlg.append(srcCard);

    // This meal's figure MOVES with the item (`previewKcal`) — the board's "540 → 605" — while
    // the verdicts stay the stored ones: the write recomputes them and a preview never guesses.
    const mealCard = el("div", "card ingmeal");
    const mealRow = el("div", "row between");
    const mealMove = el("span", "num");
    const drawMove = (): void => {
      const preview = previewKcal(meal, index, gramsNow() ?? 0);
      mealMove.textContent = fill(mc.phoneMealMove, {
        from: kn(meal.kcal), to: kn(preview?.meal ?? meal.kcal),
      });
    };
    mealRow.append(el("span", "amlab", mc.phoneThisMeal), mealMove);
    mealCard.append(mealRow, el("div", "hr"));
    const vlist = verdictListEl((meal.verdictLabels ?? []).map((v) => ({ tone: v.tone, words: v.label })));
    if (vlist !== null) mealCard.append(vlist);
    dlg.append(mealCard);

    const gramsNow = (): number | null => {
      const g = Number.parseFloat(grams.value.replace(",", "."));
      return Number.isFinite(g) && g >= 0 ? g : null;
    };
    grams.addEventListener("input", () => {
      size();
      const g = gramsNow();
      // Every item at 0g is no meal (ieat-app#1224); the bin is the way to take the last one off.
      done.disabled = g === 0 && meal.items.every((it, i) => i === index || it.grams === 0);
      const edited = g !== null && g !== item.grams;
      wasG.hidden = !edited;
      if (wasK !== null) wasK.hidden = !edited;
      const scaled = g === null ? null : scaledItem(item, g);
      kcalNow.textContent = scaled?.kcal !== undefined ? kn(scaled.kcal)
        : item.kcal !== undefined ? kn(item.kcal) : "";
      drawMove();
    });
    drawMove();

    // Both writes end in the same PATCH: this one item — the server derives the totals, and the
    // detail re-reads them on the redraw.
    const apply = (g: number | null, typed?: string): void => {
      const req = itemEditRequest(meal, index, g);
      if (req === null) { closeOverlay(); return; }
      enqueueUpdate(meal, { kind: "ingredients", edit: req }, typed === undefined ? undefined : { index, value: typed });
      closeOverlay();
    };
    const done = el("button", "cta p", mc.phoneDone) as HTMLButtonElement;
    done.type = "button";
    done.addEventListener("click", () => {
      const g = gramsNow();
      apply(g ?? item.grams, grams.value);
    });
    bin.addEventListener("click", () => apply(null));
    // Grams put back after a failed save draw their preview like typed ones.
    if (grams.value !== `${item.grams}`) grams.dispatchEvent(new Event("input"));
    dlg.append(done);
    scrim.append(dlg);
    return { node: scrim, focus: grams };
  };

  /** The share preview (#3989): Story/Post image the server renders, Text the #3875 line and the image failure fallback. */
  const cardOverlay = (meal: MealRecord): { node: HTMLElement; focus: HTMLElement } => {
    const cardCopy = mealCardCopyFor(lang);
    const scrim = el("div", "mscrim");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) closeOverlay(); });
    const dlg = el("div", "card msharecard rise");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", cardCopy.shareCard);

    const close = el("button", "mshareclose", milestonesCopyFor(lang).unlock.close) as HTMLButtonElement;
    close.type = "button";
    close.addEventListener("click", closeOverlay);
    const head = el("div", "row between msharehead");
    head.append(el("b", "d d22", cardCopy.shareCard), close);

    type Mode = "story" | "post" | "text";
    const cards = shareCardSupported(lang);
    let mode: Mode = cards ? "story" : "text";
    const seg = el("div", "mshareseg");
    const stage = el("div", "msharestage");
    const img = el("img", "mshareimg") as HTMLImageElement;
    img.alt = cardCopy.shareCard;
    const textCard = el("div", "msharetext");
    const blobs = new Map<string, Blob>();
    // The device's choices are remembered; the custom text belongs to this share only.
    const pref = (key: string, fallback: boolean): boolean => {
      try {
        const v = localStorage.getItem(key);
        return v === null ? fallback : v === "1";
      } catch { return fallback; }
    };
    let showName = pref("eait.meal-card-name", false);
    let showFrame = pref("eait.meal-card-frame", true);
    let showKcal = pref("eait.meal-card-kcal", true);
    let text = "";
    const signature = (): string => `${showName}|${showFrame}|${showKcal}|${text}`;

    const cardBlob = async (format: "story" | "post"): Promise<Blob> => {
      const key = `${format}:${portionBasis(meal)}:${signature()}`;
      const cached = blobs.get(key);
      if (cached) return cached;
      const blob = await apiBlob(MEAL_CARD(meal.id, format, portionBasis(meal), showName, { frame: showFrame, kcal: showKcal, text }));
      blobs.set(key, blob);
      return blob;
    };
    // The switches are drawn only beside a card; a text-only language keeps its calories.
    const caption = (): string => shareTextFor(meal, !cards || showKcal);
    const draw = (): void => {
      textCard.textContent = caption();
      for (const b of [...seg.querySelectorAll("button")] as HTMLButtonElement[]) {
        b.classList.toggle("on", b.dataset.mode === mode);
      }
      img.hidden = mode === "text" || !cards;
      textCard.hidden = mode !== "text" && cards;
      stage.classList.toggle("istext", mode === "text" || !cards);
      stage.classList.toggle("ispost", mode === "post");
      if (mode !== "text" && cards) {
        const format = mode;
        const sigAtStart = signature();
        void cardBlob(format).then(async (blob) => {
          if (!img.isConnected || mode !== format || signature() !== sigAtStart) return;
          img.src = await blobSrc(blob);
        }).catch(() => {
          if (!img.isConnected || mode !== format || signature() !== sigAtStart) return;
          mode = "text";
          draw();
        });
      }
    };
    const choice = (m: Mode, label: string): HTMLButtonElement => {
      const b = el("button", "", label) as HTMLButtonElement;
      b.type = "button";
      b.dataset.mode = m;
      b.addEventListener("click", () => { mode = m; draw(); });
      return b;
    };
    // Story/Post are platform format names, not sentences; Text is the composer's own translated word.
    if (cards) seg.append(choice("story", "Story 9:16"), choice("post", "Post 4:5"));
    seg.append(choice("text", shellCopyFor(lang).plusText));

    const nameRow = el("div", "msharecontrols");
    const toggle = (id: string, label: string, get: () => boolean, set: (v: boolean) => void, key: string): void => {
      const row = el("div", "msharename");
      const lab = el("span", "", label);
      lab.id = `meal-card-${id}-${meal.id}`;
      const sw = el("button", "mshareswt") as HTMLButtonElement;
      sw.type = "button";
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-labelledby", lab.id);
      sw.setAttribute("aria-checked", String(get()));
      sw.append(el("i", ""));
      sw.addEventListener("click", () => {
        set(!get());
        sw.setAttribute("aria-checked", String(get()));
        try { localStorage.setItem(key, get() ? "1" : "0"); } catch {}
        draw();
      });
      row.append(lab, sw);
      nameRow.append(row);
    };
    toggle("frame", cardCopy.showFrame, () => showFrame, (v) => { showFrame = v; }, "eait.meal-card-frame");
    toggle("kcal", cardCopy.showCalories, () => showKcal, (v) => { showKcal = v; }, "eait.meal-card-kcal");
    toggle("name", cardCopy.showMealName, () => showName, (v) => { showName = v; }, "eait.meal-card-name");
    const textInput = el("input", "msharetextin") as HTMLInputElement;
    textInput.type = "text";
    textInput.maxLength = MEAL_CARD_TEXT_MAX;
    textInput.placeholder = cardCopy.yourText;
    textInput.setAttribute("aria-label", cardCopy.yourText);
    // One redraw per pause, not per keystroke: every distinct text is a server render.
    let typing: ReturnType<typeof setTimeout> | undefined;
    textInput.addEventListener("input", () => {
      clearTimeout(typing);
      typing = setTimeout(() => { text = cleanMealCardText(textInput.value); draw(); }, 600);
    });
    nameRow.append(textInput);

    const share = el("button", "cta p", mc.phoneMenuShare) as HTMLButtonElement;
    share.type = "button";
    share.addEventListener("click", () => {
      clearTimeout(typing);
      text = cleanMealCardText(textInput.value);
      share.disabled = true;
      const done = (): void => { share.disabled = false; };
      const finish = (): void => { analytics.capture("meal_shared"); done(); closeOverlay(); };
      const fail = (): void => { done(); toast(COPY.somethingWrong); };
      const shareLine = (): void => {
        const text = caption();
        if (typeof navigator.share === "function") {
          void navigator.share({ text }).then(finish, () => done());
        } else {
          void navigator.clipboard?.writeText(text).then(() => { toast(mc.shareCopied); finish(); }, fail);
        }
      };
      if (mode === "text" || !cards) {
        shareLine();
        return;
      }
      void cardBlob(mode).then(async (blob) => {
        const file = new File([blob], `calodex-meal-${mode}.png`, { type: "image/png" });
        if (typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], text: caption() }).then(finish, () => done());
          return;
        }
        // Desktop browsers without file sharing: the image as a download, the caption on the clipboard.
        const href = URL.createObjectURL(blob);
        const a = el("a", "") as HTMLAnchorElement;
        a.href = href;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 1_000);
        await navigator.clipboard?.writeText(caption());
        toast(mc.shareCopied);
        finish();
      }).catch(shareLine);
    });

    dlg.append(head, seg, stage);
    if (cards) dlg.append(nameRow);
    dlg.append(share);
    stage.append(img, textCard);
    scrim.append(dlg);
    draw();
    return { node: scrim, focus: share };
  };

  const menuButton = (meal: MealRecord): HTMLElement => {
    const box = el("div", "mwrap");
    const btn = iconButton("dots", mc.menuButton);
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
    const popup = el("div", "mpopup");
    popup.hidden = true;
    const setOpen = (open: boolean): void => {
      popup.hidden = !open;
      btn.setAttribute("aria-expanded", `${open}`);
      closeMenu = open ? () => setOpen(false) : null;
    };
    const item = (icon: IconName, label: string, onPick: () => void): HTMLButtonElement => {
      const b = el("button", "mi") as HTMLButtonElement;
      b.type = "button";
      b.append(kitEl(ico(icon)), document.createTextNode(label));
      b.addEventListener("click", () => { setOpen(false); onPick(); });
      return b;
    };
    const reread = item("retry", mc.phoneMenuReread, () => enqueueUpdate(meal, { kind: "reread" }));
    const del = item("trash", mc.deleteCta, () => openOverlay(deleteDialog(meal)));
    del.classList.add("bad");
    // While the meal updates the one action left is Delete, which stops it (#1347).
    if (updateFor(meal.id) !== undefined) popup.append(del, el("div", "mnote", updateCopyFor(lang).deleteStops));
    else popup.append(
      // "Correct" is the one fix verb (#1546) — a panel over this detail, not the chat.
      item("pencil", mc.phoneCorrect, () => openPanel(fixPanel(meal))),
      // #3989: one Share row opens the preview; Text and a failed image download degrade to the #3875 line.
      item("share", mc.phoneMenuShare, () => openPanel(cardOverlay(meal))),
      // Nothing to re-read without a photo, so a typed meal is not offered it (ieat-app#1225).
      ...((meal.photos ?? 0) > 0 ? [reread] : []),
      item("calendar-back", mc.phoneMenuMoveYesterday, () =>
        turn(async () => {
          // A move is the re-date route (#150), not a billed turn of words — the same scoping an
          // edit goes through, and the offset resolves on the server's today, not a client's date.
          const out = await api<MealRedated>(`${MEAL(meal.id)}/redate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ dayOffset: 1 }),
          });
          // The meal left this day: follow it there rather than draw the day without it.
          location.hash = `#/meal/${encodeURIComponent(meal.id)}?d=${out.date}`;
        })),
      del,
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(popup.hidden !== false);
    });
    // A tap anywhere else puts it away; the listener cleans itself up when the screen is gone.
    document.addEventListener("click", function away(e) {
      if (!wrap.isConnected) { document.removeEventListener("click", away); return; }
      if (!popup.hidden && !(e.target as Node | null)?.isSameNode(btn) && !popup.contains(e.target as Node)) {
        setOpen(false);
      }
    });
    box.append(btn, popup);
    return box;
  };

  /** The hero's photo — the kit's `photoHero`, its src landing late through the bearer. */
  const hero = (meal: MealRecord): HTMLElement => {
    if ((meal.photos ?? 0) === 0) {
      const box = el("div", "hero mnoimg");
      box.append(kitEl(ico("chat")));
      return box;
    }
    const box = photoHeroEl({ alt: names(meal.items) }) as HTMLElement;
    const img = box.querySelector("img")!;
    void photoUrl(meal.id, 0).then((src) => {
      if (!box.isConnected) return;
      if (src === null) {
        img.remove();
        box.classList.add("mnoimg");
        box.append(kitEl(ico("chat")));
      } else {
        img.src = src;
        fitHero(box, img);
      }
    });
    return box;
  };

  const detailCard = (meal: MealRecord, day: DayResponse): HTMLElement => {
    const updating = updateFor(meal.id) !== undefined;
    const card = el("div", `card mdet${updating ? " updating" : ""}`);

    const split = el("div", "msplit");
    split.append(hero(meal));
    const sheet = el("div", "msheet");
    // The boards give the detail pane its own first row — X left, the "…" menu right — inside
    // the card; the photo is edge to edge with nothing over it (web/meal.html).
    const ctl = el("div", "row between mctl");
    const close = iconButton("x", mc.webGoneBack);
    close.addEventListener("click", closeToDiary);
    ctl.append(close, menuButton(meal));
    sheet.append(ctl);
    if (updating) sheet.append(updateBannerEl(meal.id));
    const count = mealPortionCount(meal);
    const basis = portionBasis(meal);
    const figures = shareFigures(meal);
    const basisLine = count <= 1 ? null : mealPortionBasisText(meal, basis, lang);
    if (count <= 1) {
      // A plate is the meal sheet it always was: title left, the one kcal figure right. The
      // portions stepper below it writes metadata; it does not redraw the default meal.
      sheet.append(kitEl(`<div class="row between"><div><b class="d d22">${esc(names(meal.items))}</b>` +
        `<div class="t13 m mmeta">${esc(meta(meal))}</div></div>` +
        `<span class="row kfig"><i class="ico i-kcal"></i><b class="d d28 num">${esc(kn(meal.kcal))}</b></span></div>`));
    } else {
      sheet.append(kitEl(`<div class="row between"><div><b class="d d22">${esc(names(meal.items))}</b>` +
        `<div class="t13 m mmeta">${esc(meta(meal))}</div></div></div>`));
      const seg = el("div", "mshareseg");
      seg.setAttribute("role", "tablist");
      const labels: Record<MealPortionBasis, string> = {
        whole: mc.portionsWhole,
        portion: fill(mc.portionsOneOf, { n: n(count) }),
        per100g: mc.portionsPer100,
      };
      for (const option of mealPortionBases(meal)) {
        const b = el("button", option === basis ? "on" : "", labels[option]) as HTMLButtonElement;
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", option === basis ? "true" : "false");
        b.addEventListener("click", () => {
          basisSelections.set(meal.id, option);
          void draw();
        });
        seg.append(b);
      }
      sheet.append(seg);
      const kfig = el("div", "row kfig pkfig");
      kfig.append(kitEl(ico("kcal")), el("b", "d d28 num", kn(figures.kcal)));
      if (basisLine !== null) kfig.append(el("span", "t13 m", `${UNIT_KCAL[lang]} · ${basisLine}`));
      sheet.append(kfig);
    }
    const tiles = el("div", "mcards");
    for (const [macro, value, label] of [
      ["protein", `${n(figures.protein_g)}${spellUnit(lang, "g")}`, mc.macroProtein],
      ["carbs", `${n(figures.carbs_g)}${spellUnit(lang, "g")}`, mc.macroCarbs],
      ["fat", `${n(figures.fat_g)}${spellUnit(lang, "g")}`, mc.macroFat],
    ] as const) {
      tiles.append(mcardEl({ macro, value, label, centred: true }));
    }
    sheet.append(tiles);

    // The stepper is the write: every tap asks the server to rescale the stored meal to one of the
    // new count. At 1 it is a plate and nothing about the default diary meal changes.
    const stepperRow = el("div", "row portionsrow");
    const fewer = el("button", "svbtn", "−") as HTMLButtonElement;
    const more = el("button", "svbtn", "+") as HTMLButtonElement;
    for (const [button, label, delta] of [[fewer, mc.portionsFewer, -1], [more, mc.portionsMore, 1]] as const) {
      button.type = "button";
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => {
        portionsEdit.step(meal, delta);
        paintCount();
      });
    }
    const shownCount = el("b", "num svnum");
    // A burst moves only the figure; the write goes out when it settles (#4537).
    const paintCount = (): void => {
      const shown = portionsEdit.shown(meal, updating);
      shownCount.textContent = countText(lang)(mc.portionsCount, shown);
      fewer.disabled = updating || shown <= 1;
      more.disabled = updating || shown >= MAX_MEAL_PORTIONS;
    };
    paintCount();
    const portionsCtl = el("span", "portionsctl");
    portionsCtl.append(fewer, shownCount, more);
    stepperRow.append(el("span", "svlab", mc.portionsLabel), portionsCtl);
    sheet.append(stepperRow);
    // The health score is the SERVER'S (`MealRecord.healthScore`, S10): drawn, never computed here.
    if (meal.healthScore !== null) {
      const row = scoreRowEl({
        label: sc.mealTitle,
        score: fill(sc.outOf, { n: n(meal.healthScore.score) }),
        pct: meal.healthScore.score * 10,
      });
      row.addEventListener("click", () => openOverlay(scoreOverlay(meal, day)));
      sheet.append(row);
    }
    meal.items.forEach((item, i) => {
      // Each row opens its own editor (#188): the kit's `ing` markup wrapped in a button —
      // the board's row verbatim, the control around it rather than inside it.
      const row = el("button", "ingbtn") as HTMLButtonElement;
      row.type = "button";
      // A typed item's grams is a storage unit nobody weighed (#2088): no weight shown, no editor.
      row.append(ingredientEl({
        name: item.name, ...(item.typed ? {} : { amount: fill(mc.phoneGrams, { n: n(mealPortionAmount(meal, item.grams, basis)) }) }),
        ...(item.kcal !== undefined ? { kcal: kn(mealPortionAmount(meal, item.kcal, basis)) } : {}),
      }));
      if (item.typed) row.disabled = true;
      else row.addEventListener("click", () => openPanel(ingredientPanel(meal, i)));
      sheet.append(row);
    });
    const verdicts = verdictListEl((meal.verdictLabels ?? []).map((v) => ({ tone: v.tone, words: v.label })));
    if (verdicts !== null) sheet.append(verdicts);
    sheet.append(sourcesRow());
    const correct = kitEl(`<a class="cta s">${esc(mc.webCorrect)}</a>`) as HTMLAnchorElement;
    correct.href = `#/meal/${encodeURIComponent(meal.id)}?fix`;
    sheet.append(correct);
    split.append(sheet);
    card.append(split);
    return card;
  };

  const turn = (write: () => Promise<string | void>): void => takeTurn(wrap, tell, draw, uid, write);

  const hc = homeCopyFor(lang);
  // The boards' bar on a meal frame: the streak chip + the calendar button (DIRECTION — the
  // streak and the calendar on every tab's row), the chip .wnar so only the wrapped ≤760 row
  // shows it — the wide meal boards draw the calb alone.
  let barStreak = 0;
  const barRow = (): void => {
    clear(frame.bar);
    if (barStreak > 0) {
      const chip = kitEl(tagx({
        icon: "streak", text: n(barStreak), aria: fill(hc.phoneStreakAria, { n: n(barStreak) }),
      })) as HTMLElement;
      chip.classList.add("wnar");
      frame.bar.append(chip);
    }
    const cal = dayPickerButton({
      label: hc.pickDay, value: () => viewing ?? today, max: () => today,
      // The picked day is the LIST's — the meal's own card resolves on its own day regardless.
      onPick: (d) => { location.hash = `#/meal/${encodeURIComponent(id)}?d=${encodeURIComponent(d)}`; },
    });
    frame.bar.append(cal.button, cal.input);
  };
  void api<DaysResponse>(`${DAYS}?from=${weekStart(today)}&to=${dateMinus(weekStart(today), -6)}`)
    .then((d) => { barStreak = d.streak; if (wrap.isConnected) barRow(); }).catch(() => {});

  /**
   * `web/log-queue-meal.html` — a queued photo's job id resolves here rather than to a meal: the
   * photo under the scan, the step it is on, the foods found so far, skeletons for the rest. The
   * left column is today's list with the job's row on top.
   */
  const drawQueued = async (job: Job): Promise<void> => {
    const day = await api<DayResponse>(`/diary/day?date=${today}`);
    clear(left);
    left.append(el("span", "lab", dateText(day.date)));
    const rows = el("div", "card mlist");
    rows.append(queueJobRow(job));
    for (const m of day.meals) {
      const src = (m.photos ?? 0) > 0 ? await photoUrl(m.id, 0) : null;
      rows.append(inPlace(m, () => mealRowEl(m, {
        time: mealTime(m),
        photo: src !== null ? { src } : null,
        href: `#/meal/${encodeURIComponent(m.id)}?d=${day.date}`,
      })));
    }
    left.append(rows);

    const card = el("div", "card mdet");
    const split = el("div", "msplit");
    const heroBox = el("div", "hero mqueued");
    if (job.thumb !== "") {
      const img = el("img", "") as HTMLImageElement;
      img.src = job.thumb;
      img.alt = "";
      fitHero(heroBox, img);
      heroBox.append(img);
    }
    heroBox.append(el("i", "scan"));
    split.append(heroBox);
    const sheet = el("div", "msheet");
    const ctl = el("div", "row between mctl");
    const close = iconButton("x", mc.webGoneBack);
    close.addEventListener("click", closeToDiary);
    // The boards draw the menu seat too — with no meal behind it there is nothing to open.
    const dots = iconButton("dots", mc.menuButton);
    dots.disabled = true;
    ctl.append(close, dots);
    sheet.append(ctl);
    const head = el("div", "");
    if (job.items.length > 0) head.append(el("b", "d d22", names(job.items)));
    else { const s = el("i", "sk"); s.style.width = "62%"; s.style.height = "22px"; head.append(s); }
    head.append(el("div", "t13 m mmeta",
      fill(hc.queue.beingRead, { time: localTime(zone, new Date(job.capturedAt)) })));
    sheet.append(head);
    // The four queue steps — the words already shipped: the upload line, "Foods found: {n}" once
    // the plate is named, the stream's own `line` on the step in flight, skeletons ahead of it.
    const steps = el("div", "card flat msteps");
    const nowAt = job.state === "waiting" ? 1 : job.step;
    for (let s = 1; s <= 4; s++) {
      const label = s === 1 ? hc.queue.uploading
        : s === 2 && job.items.length > 0 ? fill(hc.queue.found, { n: n(job.items.length) })
        : s === nowAt ? job.line ?? hc.queue.uploading
        : null;
      const row = el("div", `qs${s < nowAt ? " ok" : s === nowAt ? " now" : ""}`);
      const tick = el("i", "", s < nowAt ? "✓" : "");
      if (label === null) { const sk = el("i", "sk"); sk.style.width = "55%"; sk.style.height = "12px"; row.append(tick, sk); }
      else row.append(tick, el("span", "", label));
      if (s === 2 && job.items.length > 0) {
        row.append(el("small", "", job.items.map((it) => it.name).join(" · ")));
      }
      steps.append(row);
    }
    sheet.append(steps);
    sheet.append(kitEl(`<div class="card flat row between"><div>` +
      `<i class="sk" style="width:90px;height:30px"></i>` +
      `<div style="margin-top:8px"><i class="sk" style="width:40px;height:10px"></i></div></div>` +
      `<div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">` +
      `<i class="sk" style="width:80px;height:10px"></i><i class="sk" style="width:70px;height:10px"></i>` +
      `<i class="sk" style="width:60px;height:10px"></i></div></div>`));
    clear(right).append(notice, card);
  };

  const draw = async (): Promise<void> => {
    barRow();
    const job = jobFor(id);
    if (job !== undefined) { await drawQueued(job); return; }
    // The picked day (`?d=`) is the LIST's; the meal resolves on its own day — a pick into a day
    // without it keeps the card (gone is for an id that resolves nowhere).
    const { day, meal } = await findMeal(id, zone, viewing);
    let ownDay = day;
    let found = meal;
    if (found === null && viewing !== undefined) {
      const own = await findMeal(id, zone);
      found = own.meal;
      ownDay = own.day;
    }
    viewing = day.date;

    clear(left);
    left.append(el("span", "lab", dateText(day.date)));
    const rows = el("div", "card mlist");
    for (const m of day.meals) {
      const src = (m.photos ?? 0) > 0 ? await photoUrl(m.id, 0) : null;
      rows.append(inPlace(m, () => {
        const row = mealRowEl(m, {
          time: mealTime(m),
          photo: src !== null ? { src } : null,
          href: `#/meal/${encodeURIComponent(m.id)}?d=${day.date}`,
        });
        if (m.id === found?.id) row.classList.add("sel");
        return row;
      }));
    }
    left.append(rows);
    clear(right).append(notice, found === null ? goneCard() : detailCard(found, ownDay));

    // The deep links `#/meal/<id>?fix` / `?item=<n>` open their panel once, over the drawn detail,
    // then the hash loses the param — a redraw must not reopen a panel the person already closed.
    if (found !== null && pending !== null) {
      const p = pending;
      pending = null;
      history.replaceState(null, "", `#/meal/${encodeURIComponent(id)}?d=${viewing}`);
      if (p === "fix") openPanel(fixPanel(found));
      else if (p === "score") { if (found.healthScore !== null) openOverlay(scoreOverlay(found, ownDay)); }
      else if (p < found.items.length) openPanel(ingredientPanel(found, p));
    }
  };

  // The queued view redraws as the job moves; when it leaves the queue the meal has landed (the
  // diary row is where the count went) or its question now stands for a real meal id.
  let wasQueued = false;
  const offWatch = watchJobs(() => {
    if (!wrap.isConnected) { offWatch(); return; }
    const j = jobFor(id);
    if (j === undefined) { if (wasQueued) { offWatch(); location.hash = "#/"; } return; }
    if (j.mealId !== null) { offWatch(); location.hash = `#/meal/${encodeURIComponent(j.mealId)}`; return; }
    wasQueued = true;
    void draw();
  });

  // A queued turn that lands while this screen is up — a correction sent from the chat, or a kept
  // move — changes the numbers under it, so the detail redraws like the diary does.
  setRedraw(async () => {
    if (!wrap.isConnected) return;
    await draw();
  });

  await draw();
  return wrap;
}
