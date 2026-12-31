import { cleanDecimalInput } from "../shared/lang.ts";
import type { Lang } from "../shared/types.ts";

export function bindDecimalInput(input: HTMLInputElement, lang: Lang): void {
  input.type = "text";
  input.inputMode = "decimal";
  input.addEventListener("input", () => {
    const clean = cleanDecimalInput(lang, input.value);
    if (input.value !== clean) input.value = clean;
  });
}
