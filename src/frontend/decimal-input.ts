import { cleanDecimalInput } from "../shared/lang.ts";
import type { Lang } from "../shared/types.ts";

export function bindDecimalInput(input: HTMLInputElement, lang: Lang): void {
  input.type = "text";
  input.inputMode = "decimal";
  input.addEventListener("input", () => {
    const raw = input.value;
    const clean = cleanDecimalInput(lang, raw);
    if (raw === clean) return;
    const caret = input.selectionStart;
    input.value = clean;
    if (caret !== null) {
      const next = cleanDecimalInput(lang, raw.slice(0, caret)).length;
      input.setSelectionRange(next, next);
    }
  });
}
