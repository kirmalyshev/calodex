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

  it("a locked composer disables the mic and ends its session", () => {
    expect(voice).toContain("enabled?: () => boolean");
    expect(chat).toContain("enabled: () => !lockedSend()");
    expect(chat).toContain("voice?.sync()");
  });

  it("tags every recognizer event with the attempt the reducer opened (#4378)", () => {
    expect(voice).toMatch(/const opened = dispatch\(\{ type: "start", field: words\.value \}\);/);
    expect(voice).toMatch(/const attempt = opened\.attempt;/);
    expect(voice).toContain('dispatch({ type: "started", attempt })');
    expect(voice).toContain('dispatch({ type: "result", attempt, transcript: segments.join(" ") })');
    expect(voice).toContain('dispatch({ type: "error", attempt, code: e.error })');
    expect(voice).toContain('dispatch({ type: "end", attempt })');
  });

  it("draws the listening row from the tap, while the level meter waits for listening", () => {
    expect(voice).toContain("voiceActive");
    expect(voice).toMatch(/if \(session !== meterSession \|\| state\.phase !== "listening"\)/);
    expect(voice).toMatch(/r\.onstart = \(\) => \{ if \(rec === r\) \{\s*const next = dispatch\(\{ type: "started", attempt \}\);\s*if \(next\.phase === "listening"\) startMeter\(\);\s*\} \};/);
  });

  it("blur is the reducer's interrupt, so starting survives it and listening stops", () => {
    expect(voice).toContain('dispatch({ type: "interrupt" })');
    expect(voice).toMatch(/words\.addEventListener\("blur", \(e\) => \{ const to = \(e as FocusEvent\)\.relatedTarget; if \(to !== cancel && to !== mic\) interrupt\(\); \}\)/);
  });
});
