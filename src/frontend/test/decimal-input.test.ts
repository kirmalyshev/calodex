// calodex_app#5859: the web's typed decimal fields follow the reader's decimal mark. The shared
// parser is already pinned in shared/lang.test.ts; this pins the browser-side binding (text input,
// decimal keypad, typed mark rewritten as it is entered) and names every field the issue owns.
import { describe, expect, test } from "bun:test";
import { parseDecimalInput } from "../../shared/lang.ts";
import { bindDecimalInput } from "../decimal-input.ts";

type Listener = () => void;
const fakeInput = (): HTMLInputElement => {
  const listeners = new Map<string, Listener[]>();
  let stored = "";
  const input = {
    get value() { return stored; },
    set value(v: string) {
      stored = v;
      input.selectionStart = stored.length;
      input.selectionEnd = stored.length;
    },
    type: "",
    inputMode: "",
    selectionStart: 0,
    selectionEnd: 0,
    addEventListener: (kind: string, fn: Listener) => listeners.set(kind, [...(listeners.get(kind) ?? []), fn]),
    fire: (kind: string) => { for (const fn of listeners.get(kind) ?? []) fn(); },
  };
  (input as { setSelectionRange?: (start: number, end: number) => void }).setSelectionRange = (start, end) => {
    input.selectionStart = start;
    input.selectionEnd = end;
  };
  return input as unknown as HTMLInputElement & { fire(kind: string): void };
};

describe("bindDecimalInput", () => {
  for (const lang of ["en", "ru"] as const) {
    for (const typed of ["65.5", "65,5"] as const) {
      test(`${lang} accepts ${typed} and shows its own mark`, () => {
        const input = fakeInput() as HTMLInputElement & { fire(kind: string): void };
        bindDecimalInput(input, lang);
        expect(input.type).toBe("text");
        expect(input.inputMode).toBe("decimal");
        input.value = typed;
        input.fire("input");
        expect(input.value).toBe(lang === "ru" ? "65,5" : "65.5");
        expect(parseDecimalInput(lang, input.value)).toBe(65.5);
      });
    }
  }

  test("letters drop out and only the first decimal mark survives", () => {
    const input = fakeInput() as HTMLInputElement & { fire(kind: string): void };
    bindDecimalInput(input, "ru");
    input.value = "6a5,,5";
    input.fire("input");
    expect(input.value).toBe("65,5");
  });

  test("a letter dropped in the middle keeps the caret where the dropped letter was", () => {
    const input = fakeInput() as HTMLInputElement & { fire(kind: string): void };
    bindDecimalInput(input, "ru");
    input.value = "65a5";
    input.selectionStart = 3;
    input.selectionEnd = 3;
    input.fire("input");
    expect(input.value).toBe("655");
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(2);
  });

  test("a second mark dropped before the first keeps the caret after the mark typed", () => {
    const input = fakeInput() as HTMLInputElement & { fire(kind: string): void };
    bindDecimalInput(input, "ru");
    input.value = "65.,5";
    input.selectionStart = 3;
    input.selectionEnd = 3;
    input.fire("input");
    expect(input.value).toBe("65,5");
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
  });
});

describe("the four typed decimal surfaces", () => {
  const read = async (path: string): Promise<string> => Bun.file(new URL(path, import.meta.url)).text();

  test("the typed-numbers sheet parses through the shared helper, not a comma replacer", async () => {
    const src = await read("../screens/numbers.ts");
    expect(src).toContain("bindDecimalInput");
    expect(src).toContain("parseDecimalInput");
    expect(src).not.toContain('replace(",", ".")');
  });

  test("the weigh-in panel is a bound text field with a localized seed", async () => {
    const src = await read("../weigh.ts");
    expect(src).toContain("bindDecimalInput");
    expect(src).toContain("decimalInputNumbers");
    expect(src).toContain("parseDecimalInput");
    expect(src).not.toContain('field.type = "number"');
  });

  test("the profile target weight is a bound text field with a localized seed", async () => {
    const src = await read("../screens/you.ts");
    expect(src).toContain("bindDecimalInput");
    expect(src).toContain("decimalInputNumbers");
    expect(src).toContain("parseDecimalInput");
    expect(src).not.toContain('field.type = "number";\n        field.step = "0.1"');
  });

  test("the manual weigh-in editor is a bound text field with a localized seed", async () => {
    const src = await read("../screens/weigh-ins.ts");
    expect(src).toContain("bindDecimalInput");
    expect(src).toContain("decimalInputNumbers");
    expect(src).toContain("parseDecimalInput");
    expect(src).not.toContain("valueAsNumber");
  });
});
