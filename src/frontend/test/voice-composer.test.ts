// Voice composer lifecycle (calodex_app#4336, WEB-9/WEB-10): the mic reads the composer's
// placeholder and lock state through getters, so a job landing or a focus change cannot leave it
// open in a locked box or overwrite Chat's per-state prompt with a stale snapshot.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const voice = readFileSync(new URL("../voice.ts", import.meta.url).pathname, "utf8");
const chat = readFileSync(new URL("../screens/chat.ts", import.meta.url).pathname, "utf8");

describe("the voice composer's lifecycle wiring", () => {
  it("the mic reads its resting placeholder through a getter", () => {
    expect(voice).toContain("placeholder?: () => string");
    expect(voice).not.toContain("const placeholder = words.placeholder");
    expect(chat).toContain("placeholder: composerPlaceholder");
  });

  it("a locked meal update disables the mic and ends its session", () => {
    expect(voice).toContain("enabled?: () => boolean");
    expect(chat).toContain("enabled: () => !mealUpdating()");
    expect(chat).toContain("voice?.sync()");
  });
});
