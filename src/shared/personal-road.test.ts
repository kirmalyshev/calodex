import { describe, expect, it } from "bun:test";
import { lintCopy } from "./claims.ts";
import { DEFAULT_MEAL_REMINDERS, type MealReminders } from "./meal-reminders.ts";
import { barrierValues } from "./onboarding.ts";
import { dropYearAbbrev, personalRoad, type PersonalRoadInput } from "./personal-road.ts";
import cases from "./personal-road.stops.cases.json";
import { explainTargets } from "./targets.ts";
import { SITUATIONS, type Barrier, type Goal, type Profile, type Situation } from "./types.ts";

const NOW = new Date("2026-12-24T12:00:00Z");

const profile = (over: Partial<Profile> = {}): Profile => ({
  user_id: "u", lang: "ru", goal: "lose", sex: "female", birth_year: 1994, height_cm: 172, weight_kg: 74,
  target_weight_kg: 68, activity: "none", pace: "steady", units: null, barriers: [], situations: [],
  restrictions: [], ...over,
} as Profile);
const GAIN = { goal: "gain", sex: "male", birth_year: 2001, height_cm: 181, weight_kg: 64, target_weight_kg: 70, activity: "some", pace: "easy" } as const;
const KEEP = { goal: "maintain", weight_kg: 61, target_weight_kg: null, pace: null } as const;

const road = (p: Partial<Profile> = {}, over: Partial<PersonalRoadInput> = {}) => {
  const who = profile(p);
  return personalRoad({
    profile: who, basis: explainTargets(who, NOW).basis, lang: "ru", now: NOW, zone: "Europe/Berlin",
    reminders: DEFAULT_MEAL_REMINDERS, pushRefused: false, ...over,
  });
};
const ids = (p: Partial<Profile>, over: Partial<PersonalRoadInput> = {}) => road(p, over).stops.map((s) => s.id);
const answers = (goal: Goal, barriers: Barrier[], situations: Situation[] = []) => ({ goal, barriers, situations });

describe("the stops are stops.cases.json", () => {
  for (const c of cases) {
    it(`${c.goal} ${c.barriers} ${c.situations}`, () => {
      const got = road(answers(c.goal as Goal, c.barriers as Barrier[], c.situations as Situation[]))
        .stops.filter((s) => s.id !== "review").map((s) => ({ id: s.id, heading: s.label, line: s.text }));
      expect<unknown>(got).toEqual(c.stops);
    });
  }
});

describe("the three goals", () => {
  it("lose", () => {
    const r = road();
    expect(r.shape).toBe("lose");
    expect(r.title).toBe("Спасибо!\nИдём к 68кг");
    expect(r.start).toEqual({ weight: "74кг", label: "сегодня" });
    expect(r.first?.weight).toBe("73кг");
    expect(r.first?.label).toMatch(/^около \d+ (декабря|января|февраля)$/);
    expect(r.end?.weight).toBe("68кг");
    expect(r.end?.label).toMatch(/^[а-я]+ 202[789], по плану$/);
    expect(r.stops).toEqual([]);
  });
  it("gain goes up", () => {
    const r = road(GAIN);
    expect([r.shape, r.title, r.start?.weight, r.first?.weight, r.end?.weight])
      .toEqual(["gain", "Спасибо!\nИдём к 70кг", "64кг", "65кг", "70кг"]);
  });
  it("puts the Finnish plan first in the end label", () => {
    expect(road({}, { lang: "fi" }).end?.label).toMatch(/^suunnitelmassa \S+ 202\d$/);
  });
  it("keep has the corridor and the week stop a week from today", () => {
    const r = road(KEEP);
    expect(r).toMatchObject({ shape: "keep", title: "Спасибо!\nДержим 61кг", first: null, end: { weight: "60–62кг", label: "" } });
    expect(r.stops).toEqual([{ id: "review", label: "31 декабря", text: "Взвесься" }]);
  });
  it("counts the week in the account's zone", () => {
    expect(road(KEEP, { now: new Date("2026-12-24T23:30:00Z") }).stops[0]!.label).toBe("1 января");
  });
  it("puts the week stop third", () => {
    expect(ids({ ...KEEP, barriers: ["creeping"], situations: ["eating_out"] })).toEqual(["eating_out", "creeping", "review"]);
  });
  it("dates the first kilogram 7 / kgPerWeek days from today", () => {
    const who = profile();
    const basis = explainTargets(who, NOW).basis;
    const days = Math.round(7 / ((Math.abs(basis.appliedDeltaKcal) * 7) / 7700));
    const want = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" })
      .format(new Date(Date.UTC(2026, 11, 24 + days)));
    expect(road().first?.label).toBe(`около ${want}`);
  });
});

describe("what is missing", () => {
  it("no weight: thanks and the answers", () => {
    const r = road({ weight_kg: null, barriers: ["too_long"] });
    expect(r).toMatchObject({ shape: "open", title: "Спасибо!", start: null, first: null, end: null });
    expect(r.stops.map((s) => s.id)).toEqual(["too_long"]);
  });
  it("no target: open, today's weight stays", () => {
    expect(road({ target_weight_kg: null })).toMatchObject({ shape: "open", title: "Спасибо!", start: { weight: "74кг" }, first: null, end: null });
  });
  it("a keeper with no weight has no week stop", () => {
    expect(road({ ...KEEP, weight_kg: null })).toMatchObject({ shape: "open", stops: [] });
  });
  it("no date keeps the shape", () => {
    for (const over of [{ height_cm: null }, { weight_kg: 74, target_weight_kg: 30 }]) {
      const r = road(over);
      expect(r.shape).toBe("lose");
      expect(r.title).toStartWith("Спасибо!\nИдём к ");
      expect(r.first).toBeNull();
      expect(r.end?.label).toBe("");
    }
  });
  it("the first kilogram is never the goal itself", () => {
    expect(road({ weight_kg: 69, target_weight_kg: 68 }).first).toBeNull();
  });
});

describe("imperial", () => {
  it("says the first 2 lb and writes pounds", () => {
    const r = road({ units: "imperial" }, { lang: "en" });
    expect([r.start?.weight, r.first?.weight, r.end?.weight]).toEqual(["163lb", "161lb", "150lb"]);
    expect(r.title).toContain("150lb");
  });
  it("gaining too", () => {
    expect(road({ ...GAIN, units: "imperial" }, { lang: "en" }).first?.weight).toBe("143lb");
  });
});

describe("reminders", () => {
  const set = (over: Partial<MealReminders>): MealReminders => ({ ...DEFAULT_MEAL_REMINDERS, ...over });
  const forgot = answers("lose", ["forgot"]);
  it("writes the person's lunch time and the evening line's own time", () => {
    expect(road(forgot, { reminders: set({ lunch: { on: true, time: "14:15" } }) }).stops[0]!.text).toBe("В 14:15 напомним записать обед");
    expect(road(answers("lose", ["invisible"])).stops[0]!.text).toBe("Итог дня каждый вечер в 20:30");
  });
  it("lunch off: the next answer takes the place", () => {
    const off = { reminders: set({ lunch: { on: false, time: "12:30" } }) };
    expect(ids(forgot, off)).toEqual([]);
    expect(ids(answers("lose", ["forgot", "no_idea"], ["workdays"]), off)).toEqual(["no_idea"]);
    expect(ids(answers("lose", [], ["workdays", "cooking"]), off)).toEqual(["cooking"]);
  });
  it("evening off: no evening line", () => {
    const off = { reminders: set({ evening: false }) };
    expect(ids(answers("lose", ["invisible"], ["evenings"]), off)).toEqual([]);
    expect(ids(answers("gain", ["not_enough"], ["snacks"]), off)).toEqual(["snacks"]);
  });
  it("push refused: every line that needs a push is left out", () => {
    for (const goal of ["lose", "gain", "maintain"] as const) {
      const got = ids(answers(goal, [...barrierValues(goal)], [...SITUATIONS]), { pushRefused: true });
      for (const gone of ["forgot", "invisible", "not_enough", "workdays", "evenings"]) expect(got).not.toContain(gone);
      expect(got.filter((id) => id !== "review")).toHaveLength(2);
    }
  });
});

// Two people whose answers differ share no line, except where the answer is the same.
it("swap", () => {
  const lines = (p: Partial<Profile>) => {
    const r = road(p);
    return [r.title, r.start, r.first, r.end].map((x) => JSON.stringify(x))
      .concat(r.stops.flatMap((s) => [`${s.label}`, s.text]));
  };
  const a = lines({ barriers: ["forgot"], situations: ["eating_out"] });
  const b = lines({ ...GAIN, barriers: ["not_enough"], situations: ["snacks"] });
  expect(a.filter((x) => b.includes(x))).toEqual([]);
});

it("every language says a road that passes the claims lint", async () => {
  const { LANGS } = await import("./types.ts");
  for (const lang of LANGS) {
    for (const p of [{}, GAIN, KEEP, { weight_kg: null }] as Partial<Profile>[]) {
      for (const goalAnswers of [{ barriers: ["forgot"], situations: ["eating_out"] }, { barriers: ["stressful"], situations: ["evenings"] }]) {
        const r = road({ ...p, ...goalAnswers } as Partial<Profile>, { lang });
        const text = [r.title, r.start?.label, r.first?.label, r.end?.label, ...r.stops.map((s) => s.text)].filter(Boolean) as string[];
        expect(text.join(" ")).not.toMatch(/[{}]|\s[—–-]\s/);
        for (const [i, line] of text.entries()) expect(lintCopy({ [`${lang}.${i}`]: line })).toEqual([]);
      }
    }
  }
});

// Every language of the product, `ar` included: a gap would put an English line on the road.
it("every language has every line, with the English placeholders and no full stop", async () => {
  const { LANGS } = await import("./types.ts");
  const { PERSONAL_ROAD_COPY } = await import("./personal-road-copy.ts");
  const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const lang of LANGS) {
    const copy = PERSONAL_ROAD_COPY[lang];
    expect(copy, lang).toBeDefined();
    expect(Object.keys(copy!).sort(), lang).toEqual(Object.keys(PERSONAL_ROAD_COPY.en).sort());
    for (const [key, en] of Object.entries(PERSONAL_ROAD_COPY.en)) {
      const line = copy![key as keyof typeof copy];
      expect(holes(line!), `${lang}.${key}`).toEqual(holes(en));
      expect(line, `${lang}.${key}`).not.toMatch(/[.。।]$|\s[—–-](\s|$)/);
    }
  }
});

it("breaks the title once, after the thanks, and nowhere else", async () => {
  const { LANGS } = await import("./types.ts");
  const { PERSONAL_ROAD_COPY } = await import("./personal-road-copy.ts");
  for (const lang of LANGS) {
    for (const [key, line] of Object.entries(PERSONAL_ROAD_COPY[lang] ?? {})) {
      expect(line.split("\n").length, `${lang}.${key}`).toBe(key === "titleReach" || key === "titleKeep" ? 2 : 1);
    }
  }
});

it("writes the first of a French month as 1er", () => {
  expect(road(KEEP, { lang: "fr", now: new Date("2026-12-25T12:00:00Z") }).stops[0]!.label).toBe("1er janvier");
});

describe("already at or past the target", () => {
  for (const [name, over] of [
    ["lose, at it", { weight_kg: 68 }], ["lose, past it", { weight_kg: 66 }],
    ["gain, at it", { ...GAIN, weight_kg: 70 }], ["gain, past it", { ...GAIN, weight_kg: 72 }],
  ] as [string, Partial<Profile>][]) {
    it(`${name}: no road in the wrong direction`, () => {
      const r = road({ ...over, barriers: ["too_long"] });
      expect(r).toMatchObject({ shape: "open", title: "Спасибо!", first: null, end: null });
      expect(r.start?.label).toBe("сегодня");
      expect(r.stops.map((s) => s.id)).toEqual(["too_long"]);
    });
  }
});

it("leaves the first stop out when in pounds it reads as the target", () => {
  // 126lb to 124lb, stored to 0.1kg: 1kg apart, more than 2lb, and the first 2lb is the target.
  const r = road({ units: "imperial", weight_kg: 57.2, target_weight_kg: 56.2 }, { lang: "en" });
  expect([r.start?.weight, r.end?.weight, r.first]).toEqual(["126lb", "124lb", null]);
});

it("drops the year's abbreviation where ICU writes one", () => {
  for (const lang of ["ru", "uk", "bg"] as const) {
    expect(road({}, { lang }).end?.label, lang).toMatch(/ 202\d, /);
  }
});

// The space before "г."/"р." is whatever white space the runtime's ICU wrote: an ordinary one
// in bun, U+00A0 or U+202F on a phone.
for (const [name, space] of [["an ordinary space", " "], ["U+00A0", "\u00A0"], ["U+202F", "\u202F"]] as const) {
  it(`drops the year's abbreviation after ${name}`, () => {
    expect(dropYearAbbrev(`май 2027${space}г.`)).toBe("май 2027");
    expect(dropYearAbbrev(`травень 2027${space}р.`)).toBe("травень 2027");
  });
}
