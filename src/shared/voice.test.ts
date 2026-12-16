import { describe, expect, test } from "bun:test";
import { MAX_USER_LINE } from "./contract.ts";
import { VOICE_IDLE, voiceActive, voiceReduce, type VoiceEvent, type VoiceState } from "./voice.ts";

const run = (events: VoiceEvent[], from: VoiceState = VOICE_IDLE): VoiceState => events.reduce(voiceReduce, from);
const start = (field = "", events: VoiceEvent[] = [], asking = false): VoiceState => run([{ type: "start", field, asking }, ...events]);
const listening = (field = "", events: VoiceEvent[] = []): VoiceState => {
  const s = start(field);
  return run([{ type: "started", attempt: s.attempt }, ...events], s);
};
const asIdle = (s: VoiceState): Extract<VoiceState, { phase: "idle" }> => {
  if (s.phase !== "idle") throw new Error(`expected idle, got ${s.phase}`);
  return s;
};

describe("voiceReduce (calodex_app#4104, #4378)", () => {
  test("start records the field as base and waits for the recognizer in starting", () => {
    const s = start("two eggs");
    expect(s).toEqual({
      phase: "starting", attempt: 1, asking: false,
      base: "two eggs", heard: "", text: "two eggs",
    });
    expect("blocked" in s).toBe(false);
    expect("note" in s).toBe(false);
    expect(voiceActive(s)).toBe(true);
  });

  test("the recognizer's start answer moves the current attempt to listening", () => {
    const s = listening("two eggs");
    expect(s).toMatchObject({ phase: "listening", attempt: 1, base: "two eggs", text: "two eggs" });
  });

  test("a stale started answer does not move a newer attempt", () => {
    const first = start("");
    const newer = run([{ type: "stop" }, { type: "start", field: "new", asking: false }], first);
    expect(newer).toMatchObject({ phase: "starting", attempt: first.attempt + 1 });
    expect(voiceReduce(newer, { type: "started", attempt: first.attempt })).toBe(newer);
    expect(newer.phase).toBe("starting");
  });

  test("result appends to an empty base with no space", () => {
    const s = listening();
    expect(run([{ type: "result", attempt: s.attempt, transcript: "toast" }], s).text).toBe("toast");
  });

  test("result appends to a non-empty base with one space", () => {
    const s = listening("two eggs");
    expect(run([{ type: "result", attempt: s.attempt, transcript: "and toast" }], s).text).toBe("two eggs and toast");
  });

  test("a result is valid while starting too, without answering started for it", () => {
    const s = start("");
    const next = voiceReduce(s, { type: "result", attempt: s.attempt, transcript: "toast" });
    expect(next).toMatchObject({ phase: "starting", heard: "toast", text: "toast" });
  });

  test("each result is the whole transcript, not a delta", () => {
    const s = listening("a");
    const next = run([
      { type: "result", attempt: s.attempt, transcript: "b" },
      { type: "result", attempt: s.attempt, transcript: "b c" },
    ], s);
    expect(next.text).toBe("a b c");
  });

  test("result is clipped to MAX_USER_LINE, and reaching the clip ends the session", () => {
    const s = listening("x".repeat(490));
    const next = voiceReduce(s, { type: "result", attempt: s.attempt, transcript: "y".repeat(50) });
    expect(next.text.length).toBe(MAX_USER_LINE);
    expect(next.text).toBe(`${"x".repeat(490)} ${"y".repeat(9)}`);
    expect(next.phase).toBe("idle");
  });

  test("a result under the clip keeps listening", () => {
    const s = listening();
    expect(voiceReduce(s, { type: "result", attempt: s.attempt, transcript: "y".repeat(MAX_USER_LINE - 1) }).phase).toBe("listening");
  });

  test("a result exactly at the clip ends the session", () => {
    const s = listening();
    const next = voiceReduce(s, { type: "result", attempt: s.attempt, transcript: "y".repeat(MAX_USER_LINE) });
    expect(next.text.length).toBe(MAX_USER_LINE);
    expect(next.phase).toBe("idle");
  });

  test("a result after the session stopped is ignored", () => {
    const s = listening();
    const next = run([
      { type: "result", attempt: s.attempt, transcript: "a" },
      { type: "stop" },
      { type: "result", attempt: s.attempt, transcript: "a b" },
    ], s);
    expect(next.text).toBe("a");
  });

  test("a result from an older attempt is ignored by a new attempt", () => {
    const first = listening();
    const stopped = voiceReduce(first, { type: "stop" });
    const second = voiceReduce(stopped, { type: "start", field: "new", asking: false });
    const next = voiceReduce(second, { type: "result", attempt: first.attempt, transcript: "stale" });
    expect(next).toBe(second);
    expect(next.text).toBe("new");
  });

  test("cancel restores exactly a non-empty base and clears the note", () => {
    const s = listening("two eggs");
    const next = run([
      { type: "result", attempt: s.attempt, transcript: "and toast" },
      { type: "error", attempt: s.attempt, code: "network" },
      { type: "cancel" },
    ], s);
    expect(next).toMatchObject({ phase: "idle", note: null, text: "two eggs" });
  });

  test("cancel restores an empty base", () => {
    const s = listening();
    expect(run([
      { type: "result", attempt: s.attempt, transcript: "toast" },
      { type: "cancel" },
    ], s).text).toBe("");
  });

  test("stop while idle changes nothing", () => {
    expect(voiceReduce(VOICE_IDLE, { type: "stop" })).toBe(VOICE_IDLE);
  });

  test("stop keeps the text", () => {
    const s = listening("a");
    const next = run([{ type: "result", attempt: s.attempt, transcript: "b" }, { type: "stop" }], s);
    expect(next).toMatchObject({ phase: "idle", text: "a b" });
  });

  test("start records whether its surface is asking the OS permission prompt", () => {
    expect(start("a", [], true)).toMatchObject({ phase: "starting", asking: true });
  });

  test("an interrupt while starting ends the attempt and keeps the text", () => {
    const s = start("a");
    expect(voiceReduce(s, { type: "interrupt" })).toMatchObject({ phase: "idle", text: "a" });
  });

  test("an interrupt while the OS permission prompt is asking changes nothing", () => {
    const s = start("a", [], true);
    expect(voiceReduce(s, { type: "interrupt" })).toBe(s);
    expect(s).toMatchObject({ phase: "starting", asking: true, text: "a" });
  });

  test("the permission prompt flag does not follow the attempt into listening", () => {
    const s = start("a", [], true);
    const next = voiceReduce(s, { type: "started", attempt: s.attempt });
    expect(next).toMatchObject({ phase: "listening" });
    expect("asking" in next).toBe(false);
  });

  test("an interrupt while listening stops and keeps the text", () => {
    const s = listening("a");
    const next = run([{ type: "result", attempt: s.attempt, transcript: "b" }, { type: "interrupt" }], s);
    expect(next).toMatchObject({ phase: "idle", text: "a b" });
  });

  test("typing stops, keeps the text, and clears the note", () => {
    const s = listening("a");
    const next = run([
      { type: "result", attempt: s.attempt, transcript: "b" },
      { type: "error", attempt: s.attempt, code: "network" },
      { type: "typed" },
    ], s);
    expect(next).toMatchObject({ phase: "idle", note: null, text: "a b" });
  });

  test("sent returns to idle but keeps the attempt counter monotonic", () => {
    const s = listening("a");
    const next = run([{ type: "result", attempt: s.attempt, transcript: "b" }, { type: "sent" }], s);
    expect(next).toEqual({ ...VOICE_IDLE, attempt: s.attempt });
    expect(voiceReduce(next, { type: "start", field: "", asking: false }).attempt).toBe(s.attempt + 1);
  });

  test("end with nothing heard is the nothing note, even over a non-empty base", () => {
    const s = listening("two eggs");
    expect(voiceReduce(s, { type: "end", attempt: s.attempt })).toMatchObject({ phase: "idle", note: "nothing", text: "two eggs" });
  });

  test("end after words keeps them and writes no note", () => {
    const s = listening();
    const next = run([{ type: "result", attempt: s.attempt, transcript: "toast" }, { type: "end", attempt: s.attempt }], s);
    expect(next).toMatchObject({ phase: "idle", note: null, text: "toast" });
  });

  test("a stale end is refused by a new attempt", () => {
    const first = listening();
    const stopped = voiceReduce(first, { type: "stop" });
    const second = voiceReduce(stopped, { type: "start", field: "new", asking: false });
    expect(voiceReduce(second, { type: "end", attempt: first.attempt })).toBe(second);
    expect(second).toMatchObject({ phase: "starting", text: "new" });
  });

  test("a stale error is refused by a new attempt", () => {
    const first = listening();
    const stopped = voiceReduce(first, { type: "stop" });
    const second = voiceReduce(stopped, { type: "start", field: "new", asking: false });
    expect(voiceReduce(second, { type: "error", attempt: first.attempt, code: "aborted" })).toBe(second);
    expect(second).toMatchObject({ phase: "starting", text: "new" });
  });

  test("end after cancel writes no note: the session was already resolved", () => {
    const s = listening("a");
    expect(asIdle(run([{ type: "cancel" }, { type: "end", attempt: s.attempt }], s)).note).toBe(null);
  });

  test("end after stop or typing writes no note", () => {
    const s = listening();
    expect(asIdle(run([{ type: "stop" }, { type: "end", attempt: s.attempt }], s)).note).toBe(null);
    expect(asIdle(run([{ type: "typed" }, { type: "end", attempt: s.attempt }], s)).note).toBe(null);
  });

  test("end never overwrites an error's note", () => {
    const s = listening();
    expect(asIdle(run([{ type: "error", attempt: s.attempt, code: "network" }, { type: "end", attempt: s.attempt }], s)).note).toBe("unavailable");
  });

  test("not-allowed is denied and blocked", () => {
    const s = listening();
    expect(voiceReduce(s, { type: "error", attempt: s.attempt, code: "not-allowed" })).toMatchObject({ phase: "idle", blocked: true, note: "denied" });
  });

  test("language-not-supported is unavailable, not blocked", () => {
    const s = listening();
    expect(voiceReduce(s, { type: "error", attempt: s.attempt, code: "language-not-supported" })).toMatchObject({ phase: "idle", blocked: false, note: "unavailable" });
  });

  test("an unknown error is unavailable, not blocked", () => {
    const s = listening();
    expect(voiceReduce(s, { type: "error", attempt: s.attempt, code: "something-new" })).toMatchObject({ blocked: false, note: "unavailable" });
  });

  test("no-speech is the nothing note", () => {
    const s = listening();
    expect(asIdle(voiceReduce(s, { type: "error", attempt: s.attempt, code: "no-speech" })).note).toBe("nothing");
  });

  test("aborted only stops, with no note", () => {
    const s = listening();
    expect(voiceReduce(s, { type: "error", attempt: s.attempt, code: "aborted" })).toMatchObject({ phase: "idle", note: null });
  });

  test("an error after the session resolved writes nothing", () => {
    const s = listening();
    expect(asIdle(run([{ type: "stop" }, { type: "error", attempt: s.attempt, code: "network" }], s)).note).toBe(null);
    expect(asIdle(run([{ type: "cancel" }, { type: "error", attempt: s.attempt, code: "not-allowed" }], s)).blocked).toBe(false);
  });

  test.each([
    ["not-allowed", "denied", true], ["no-speech", "nothing", false], ["speech-timeout", "nothing", false],
    ["language-not-supported", "unavailable", false], ["network", "unavailable", false],
    ["audio-capture", "unavailable", false], ["service-not-allowed", "unavailable", false], ["start-failed", "unavailable", false],
  ] as const)("error %s is %s", (code, note, blocked) => {
    const s = listening();
    expect(voiceReduce(s, { type: "error", attempt: s.attempt, code })).toMatchObject({ phase: "idle", note, blocked });
  });

  test("a new start clears blocked and the note", () => {
    const first = listening();
    const denied = voiceReduce(first, { type: "error", attempt: first.attempt, code: "not-allowed" });
    const next = voiceReduce(denied, { type: "start", field: "", asking: false });
    expect(next).toMatchObject({ phase: "starting", attempt: first.attempt + 1 });
    expect("blocked" in next).toBe(false);
    expect("note" in next).toBe(false);
  });

  test("a second start while starting or listening changes nothing", () => {
    const starting = start("a");
    expect(voiceReduce(starting, { type: "start", field: "again", asking: false })).toBe(starting);
    const active = listening("a");
    expect(voiceReduce(active, { type: "start", field: "again", asking: false })).toBe(active);
  });

  test("every phase × event pair is listed exactly where the table means it", () => {
    const events = (attempt: number): Record<VoiceEvent["type"], VoiceEvent> => ({
      start: { type: "start", field: "again", asking: false },
      started: { type: "started", attempt },
      stop: { type: "stop" },
      cancel: { type: "cancel" },
      interrupt: { type: "interrupt" },
      result: { type: "result", attempt, transcript: "words" },
      error: { type: "error", attempt, code: "network" },
      end: { type: "end", attempt },
      typed: { type: "typed" },
      sent: { type: "sent" },
    });
    const accepted: Record<VoiceState["phase"], VoiceEvent["type"][]> = {
      idle: ["start", "cancel", "typed", "sent"],
      starting: ["started", "result", "error", "end", "stop", "cancel", "interrupt", "typed", "sent"],
      listening: ["result", "error", "end", "stop", "cancel", "interrupt", "typed", "sent"],
    };
    const states: Record<VoiceState["phase"], VoiceState> = { idle: VOICE_IDLE, starting: start("base"), listening: listening("base") };
    const types = Object.keys(events(1)) as VoiceEvent["type"][];
    expect(types).toHaveLength(10);
    for (const phase of ["idle", "starting", "listening"] as const) {
      const s = states[phase];
      const byType = events(s.attempt);
      for (const type of types) {
        const next = voiceReduce(s, byType[type]);
        if (accepted[phase].includes(type)) expect(next, `${phase} × ${type}`).not.toBe(s);
        else expect(next, `${phase} × ${type}`).toBe(s);
      }
    }
  });
});
