// `#/you/workouts` — Workouts from Apple Health, read only (calodex_app#4960): this week's minutes
// over a bar a day, then every workout, newest first. One phone-width column; a browser cannot
// connect Health, so with nothing sent it only says where Health lives.

import { healthLabel, healthScreenCopyFor } from "../../shared/health-copy.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { progressCopyFor } from "../../shared/app/progress-copy.ts";
import { HEALTH_RETENTION_DAYS } from "../../shared/contract.ts";
import { localDate } from "../../shared/dates.ts";
import { t, weekdayLetters } from "../../shared/lang.ts";
import { ico } from "../../shared/ui/kit.ts";
import { WORKOUT_COPY } from "../../shared/workout-copy.ts";
import { workoutIconSvg } from "../../shared/workout-icons.ts";
import { workoutDays } from "../api.ts";
import { healthDoor } from "../health-door.ts";
import { HEALTH_LINK, healthQrSvg } from "../health-qr.ts";
import { kitEl, weekBarsEl } from "../kit.ts";
import { el, lang, profileBar, refusalWords, type Frame } from "../shell.ts";
import { workoutsList } from "../workouts-view.ts";

export async function workoutsScreen(frame: Frame): Promise<HTMLElement> {
  const wrap = el("section", "wks");
  const top = el("div", "wkt");
  const back = el("a", "ib") as HTMLAnchorElement;
  back.href = "#/you";
  back.setAttribute("aria-label", healthScreenCopyFor(lang).back);
  back.append(kitEl(ico("chevron-left")));
  top.append(back, el("h1", "d d22", healthLabel("workouts", lang)), el("span", "ib ghost"));
  wrap.append(top);
  const zone = frame.me?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  profileBar(frame, zone);

  let model: ReturnType<typeof workoutsList>;
  try {
    model = workoutsList(await workoutDays(HEALTH_RETENTION_DAYS), lang, zone, localDate(zone));
  } catch (err) {
    wrap.append(el("p", "notice", refusalWords(err)));
    return wrap;
  }
  if (model.state === "unsent") {
    const card = el("div", "card");
    card.append(el("h2", "wkh", model.title), el("p", "t13 m", model.body));
    const door = document.querySelector('meta[name="eait-health-link"]') === null
      ? null : healthDoor(navigator.userAgent, navigator.maxTouchPoints);
    const label = healthScreenCopyFor(lang).connect.title;
    if (door === "button") {
      const go = el("a", "cta p", label) as HTMLAnchorElement;
      go.href = HEALTH_LINK;
      card.append(go);
    } else if (door === "qr") {
      const code = el("div", "wkscan");
      code.append(kitEl(healthQrSvg(label)), el("p", "t13 m", t(lang)(WORKOUT_COPY).scanWithIphone));
      card.append(code);
    }
    wrap.append(card);
    return wrap;
  }

  const week = el("div", "card");
  const figure = el("div", "wkfig");
  figure.append(el("b", "d d28 num", String(model.week.total)), el("span", "t13 m", model.unit));
  const chart = weekBarsEl(model.week.perDay.map((m) => m === null ? null : { eaten: m, over: 0 }), null, {
    todayIndex: model.week.todayIndex, letters: weekdayLetters(lang), planLabel: "",
  });
  chart.setAttribute("aria-label", `${progressCopyFor(lang).weekLabel}: ${model.week.total} ${model.unit}`);
  week.append(el("span", "lab", progressCopyFor(lang).weekLabel), figure, chart);

  const list = el("div", "card wkl");
  for (const w of model.rows) {
    const row = el("div", "meal");
    const tile = el("div", "ph chat");
    tile.append(kitEl(workoutIconSvg(w.kind)));
    const words = el("div", "mm");
    words.append(el("b", "", w.name), el("small", "", w.detail));
    const minutes = el("div", "kc num", String(w.minutes));
    minutes.append(el("small", "", model.unit));
    row.append(tile, words, minutes);
    list.append(row);
  }
  wrap.append(week, el("h2", "wkr", homeCopyFor(lang).recentlyUploaded), list);
  return wrap;
}
