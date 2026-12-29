// calodex#1448: the row shows the translated name, so the add button's aria-label must say the
// same name — a screen reader hearing the English one reads a different food than the eye sees.
// This draws a REAL row through the sheet with a minimal DOM stub: the <b> text and the button's
// aria-label are read off the produced tree, not the source text.
import { describe, expect, test } from "bun:test";
import type { FoodRef } from "../../shared/foods.ts";

class FakeEl {
  tagName: string;
  children: FakeEl[] = [];
  textContent = "";
  hidden = false;
  disabled = false;
  type = "";
  value = "";
  placeholder = "";
  autocomplete = "";
  private cls = new Set<string>();
  private attrs = new Map<string, string>();
  private listeners = new Map<string, ((e?: unknown) => void)[]>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  set className(v: string) { this.cls = new Set(v.split(/\s+/).filter(Boolean)); }
  get className() { return [...this.cls].join(" "); }
  get classList() {
    const cls = this.cls;
    return {
      contains: (n: string) => cls.has(n),
      add: (n: string) => cls.add(n),
      toggle: (n: string, force?: boolean) => {
        const on = force ?? !cls.has(n);
        if (on) cls.add(n); else cls.delete(n);
        return on;
      },
    };
  }
  setAttribute(n: string, v: string) { this.attrs.set(n, v); }
  getAttribute(n: string) { return this.attrs.get(n) ?? null; }
  addEventListener(ev: string, fn: (e?: unknown) => void) {
    this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]);
  }
  fire(ev: string, e?: unknown) { for (const fn of this.listeners.get(ev) ?? []) fn(e); }
  click() { this.fire("click"); }
  focus() {}
  blur() {}
  append(...nodes: (FakeEl | string)[]) {
    for (const n of nodes) this.children.push(typeof n === "string" ? Object.assign(new FakeEl("span"), { textContent: n }) : n);
  }
  appendChild(n: FakeEl) { this.children.push(n); return n; }
  replaceChildren(...nodes: FakeEl[]) { this.children = [...nodes]; }
  remove() {}
  scrollIntoView() {}
  private walk(out: FakeEl[] = []): FakeEl[] {
    for (const c of this.children) { out.push(c); c.walk(out); }
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const byClass = sel.startsWith(".");
    const name = byClass ? sel.slice(1) : sel.toUpperCase();
    return this.walk().filter((n) => (byClass ? n.cls.has(name) : n.tagName === name));
  }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
}

const documentStub = {
  documentElement: { lang: "en" },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag: string) => new FakeEl(tag),
  createTextNode: (t: string) => t,
  body: new FakeEl("body"),
};
const domParserStub = class {
  parseFromString(markup: string) {
    const el = new FakeEl("i");
    el.setAttribute("data-markup", String(markup).slice(0, 40));
    return { body: { firstElementChild: el } };
  }
};

const ref = (id: string, name: string, names: Record<string, string>): FoodRef => ({
  id, source: "bls", name, name_de: null, name_en: null, names, category: null,
  kcal_per_100g: 100, protein_g_per_100g: 10, carbs_g_per_100g: 3, fat_g_per_100g: 5,
  satfat_g_per_100g: null, fiber_g_per_100g: null, sugar_g_per_100g: null, sodium_mg_per_100g: null,
  nutrients: {}, portions: [], source_url: null, attribution: [],
});

describe("food search row's spoken name (#1448)", () => {
  test("a drawn row's <b> and its add button's aria-label say the same (translated) name", async () => {
    const g = globalThis as Record<string, unknown>;
    const was = { document: g.document, DOMParser: g.DOMParser, fetch: g.fetch };
    g.document = documentStub;
    g.DOMParser = domParserStub;
    const food = ref("bls:t1", "Tvorog", { ru: "творог" });
    g.fetch = async (url: unknown) =>
      new Response(JSON.stringify(
        String(url).includes("session/token") ? { token: "t" }
        : { foods: [food], attributions: [], lang: "ru" },
      ));
    try {
      const { signIn } = await import("../api.ts");
      const { foodSearchSheet } = await import("../screens/food-search.ts");
      await signIn();
      const sheet = foodSearchSheet({
        lang: "ru" as never, left: null, canTell: () => false,
        onTell: () => {}, onNumbers: () => {}, onClose: () => {}, onLogged: () => {},
      }) as unknown as FakeEl;
      const field = sheet.querySelector("input")!;
      field.value = "творог";
      field.fire("input");
      let row: FakeEl | null = null;
      for (let i = 0; i < 100 && !row; i++) {
        await new Promise((r) => setTimeout(r, 20));
        row = sheet.querySelector(".fs-row");
      }
      expect(row).toBeTruthy();
      const shown = row!.querySelector("b")!.textContent;
      const spoken = row!.querySelector(".fs-add")!.getAttribute("aria-label");
      expect(shown).toBe("творог");
      expect(spoken).toContain("творог");
      expect(spoken).not.toContain("Tvorog");
    } finally {
      const { forget } = await import("../api.ts");
      forget();
      g.document = was.document; g.DOMParser = was.DOMParser; g.fetch = was.fetch;
    }
  });
});
