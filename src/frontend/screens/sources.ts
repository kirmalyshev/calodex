// "How we calculate" (calodex_app#4013, App Review 1.4.1): the published sources behind every
// number a meal result shows, reached from the row under the meal, the score overlay and the first
// verdict. Each topic is a heading, one sentence, and its sources as real links; the food tables
// are `FOOD_SOURCES`, named, never retyped. Back is history's, because three screens open it.

import { FOOD_SOURCES } from "../../shared/foods.ts";
import { SOURCE_TOPIC_ORDER, sourcesFor } from "../../shared/sources.ts";
import { sourcesCopyFor } from "../../shared/app/sources-copy.ts";
import { fillCopy as fill } from "../copy.ts";
import { kitEl } from "../kit.ts";
import { el, lang } from "../shell.ts";
import { ico } from "../../shared/ui/kit.ts";

/** The food tables a user can look up; fooddb's own recipes are not a published table. */
const foodTables = (): string[] =>
  Object.entries(FOOD_SOURCES).filter(([id]) => id !== "recipe").map(([, s]) => s!.name);

export function sourcesScreen(): HTMLElement {
  const c = sourcesCopyFor(lang);
  const wrap = el("section", "srcs");

  const top = el("div", "mtop");
  const back = el("a", "ib") as HTMLAnchorElement;
  back.href = "#/";
  back.setAttribute("aria-label", c.title);
  back.addEventListener("click", (e) => {
    if (history.length > 1) { e.preventDefault(); history.back(); }
  });
  back.append(kitEl(ico("chevron-left")));
  top.append(back, el("h1", "d d22", c.title));
  wrap.append(top, el("p", "t13 m", c.estimate));

  const card = el("div", "card flat srcl");
  for (const topic of SOURCE_TOPIC_ORDER) {
    const words = c.topics[topic];
    const sec = el("div", "srct");
    sec.append(el("b", "", words.title), el("p", "t13 m", words.body));
    const list = el("ul", "srcu");
    for (const s of sourcesFor(topic)) {
      const a = el("a", "t13", s.cite) as HTMLAnchorElement;
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.setAttribute("aria-label", fill(c.opens, { cite: s.cite }));
      const li = el("li", "");
      li.append(a);
      list.append(li);
    }
    sec.append(list);
    card.append(sec);
  }
  const foods = el("div", "srct");
  foods.append(el("b", "", c.topics.foods.title), el("p", "t13 m", c.topics.foods.body),
    el("p", "t13", foodTables().join(" · ")));
  card.append(foods);
  wrap.append(card, el("p", "t13 m srco", c.ownRule));
  return wrap;
}

