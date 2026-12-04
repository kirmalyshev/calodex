import { describe, expect, test } from "bun:test";
import { MAX_USER_LINE } from "./contract.ts";
import { VOICE_IDLE, voiceReduce, type VoiceEvent, type VoiceState } from "./voice.ts";

const run = (events: VoiceEvent[], from: VoiceState = VOICE_IDLE): VoiceState => events.reduce(voiceReduce, from);

describe("voiceReduce (calodex_app#4104)", () => {
  test("start records the field as base and listens", () => {
    const s = run([{ type: "start", field: "two eggs" }]);
    expect(s).toEqual({ listening: true, blocked: false, note: null, base: "two eggs", heard: "", text: "two eggs" });
  });

  test("result appends to an empty base with no space", () => {
    expect(run([{ type: "start", field: "" }, { type: "result", transcript: "toast" }]).text).toBe("toast");
  });

  test("result appends to a non-empty base with one space", () => {
    expect(run([{ type: "start", field: "two eggs" }, { type: "result", transcript: "and toast" }]).text).toBe("two eggs and toast");
  });

  test("each result is the whole transcript, not a delta", () => {
    const s = run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }, { type: "result", transcript: "b c" }]);
    expect(s.text).toBe("a b c");
  });

  test("result is clipped to MAX_USER_LINE, and reaching the clip stops listening", () => {
    const s = run([{ type: "start", field: "x".repeat(490) }, { type: "result", transcript: "y".repeat(50) }]);
    expect(s.text.length).toBe(MAX_USER_LINE);
    expect(s.text).toBe(`${"x".repeat(490)} ${"y".repeat(9)}`);
    expect(s.listening).toBe(false);
  });

  test("a result under the clip keeps listening", () => {
    const s = run([{ type: "start", field: "" }, { type: "result", transcript: "y".repeat(MAX_USER_LINE - 1) }]);
    expect(s.listening).toBe(true);
  });

  test("a result exactly at the clip stops listening", () => {
    const s = run([{ type: "start", field: "" }, { type: "result", transcript: "y".repeat(MAX_USER_LINE) }]);
    expect(s.text.length).toBe(MAX_USER_LINE);
    expect(s.listening).toBe(false);
  });

  test("a result after listening stopped is ignored", () => {
    const s = run([{ type: "start", field: "" }, { type: "result", transcript: "a" }, { type: "stop" }, { type: "result", transcript: "a b" }]);
    expect(s.text).toBe("a");
  });

  test("cancel restores exactly a non-empty base and clears the note", () => {
    const s = run([
      { type: "start", field: "two eggs" }, { type: "result", transcript: "and toast" },
      { type: "error", code: "network" }, { type: "cancel" },
    ]);
    expect(s).toMatchObject({ listening: false, note: null, text: "two eggs" });
  });

  test("cancel restores an empty base", () => {
    expect(run([{ type: "start", field: "" }, { type: "result", transcript: "toast" }, { type: "cancel" }]).text).toBe("");
  });

  test("stop while idle changes nothing", () => {
    expect(voiceReduce(VOICE_IDLE, { type: "stop" })).toBe(VOICE_IDLE);
  });

  test("stop keeps the text", () => {
    const s = run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }, { type: "stop" }]);
    expect(s).toMatchObject({ listening: false, text: "a b" });
  });

  test("typing stops, keeps the text, and clears the note", () => {
    const s = run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }, { type: "error", code: "network" }, { type: "typed" }]);
    expect(s).toMatchObject({ listening: false, note: null, text: "a b" });
  });

  test("sent returns to idle", () => {
    expect(run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }, { type: "sent" }])).toEqual(VOICE_IDLE);
  });

  test("end with nothing heard is the nothing note, even over a non-empty base", () => {
    const s = run([{ type: "start", field: "two eggs" }, { type: "end" }]);
    expect(s).toMatchObject({ listening: false, note: "nothing", text: "two eggs" });
  });

  test("end after words keeps them and writes no note", () => {
    const s = run([{ type: "start", field: "" }, { type: "result", transcript: "toast" }, { type: "end" }]);
    expect(s).toMatchObject({ listening: false, note: null, text: "toast" });
  });

  test("end after cancel writes no note: the session was already resolved", () => {
    expect(run([{ type: "start", field: "a" }, { type: "cancel" }, { type: "end" }]).note).toBe(null);
  });

  test("end after stop or typing writes no note", () => {
    expect(run([{ type: "start", field: "" }, { type: "stop" }, { type: "end" }]).note).toBe(null);
    expect(run([{ type: "start", field: "" }, { type: "typed" }, { type: "end" }]).note).toBe(null);
  });

  test("end never overwrites an error's note", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "network" }, { type: "end" }]).note).toBe("unavailable");
  });

  test("not-allowed is denied and blocked", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "not-allowed" }])).toMatchObject({ listening: false, blocked: true, note: "denied" });
  });

  test("language-not-supported is unavailable, not blocked", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "language-not-supported" }])).toMatchObject({ listening: false, blocked: false, note: "unavailable" });
  });

  test("an unknown error is unavailable, not blocked", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "something-new" }])).toMatchObject({ blocked: false, note: "unavailable" });
  });

  test("no-speech is the nothing note", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "no-speech" }]).note).toBe("nothing");
  });

  test("aborted only stops, with no note", () => {
    expect(run([{ type: "start", field: "" }, { type: "error", code: "aborted" }])).toMatchObject({ listening: false, note: null });
  });

  test("an error after the session resolved writes nothing", () => {
    expect(run([{ type: "start", field: "" }, { type: "stop" }, { type: "error", code: "network" }]).note).toBe(null);
    expect(run([{ type: "start", field: "" }, { type: "cancel" }, { type: "error", code: "not-allowed" }]).blocked).toBe(false);
  });

  test.each([
    ["not-allowed", "denied", true], ["no-speech", "nothing", false], ["speech-timeout", "nothing", false],
    ["language-not-supported", "unavailable", false], ["network", "unavailable", false],
    ["audio-capture", "unavailable", false], ["service-not-allowed", "unavailable", false], ["start-failed", "unavailable", false],
  ] as const)("error %s is %s", (code, note, blocked) => {
    expect(run([{ type: "start", field: "" }, { type: "error", code }])).toMatchObject({ listening: false, note, blocked });
  });

  test("sent while listening stops and returns to idle", () => {
    const s = run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }]);
    expect(s.listening).toBe(true);
    expect(voiceReduce(s, { type: "sent" })).toEqual(VOICE_IDLE);
  });

  test("a new start clears blocked and the note", () => {
    const s = run([{ type: "start", field: "" }, { type: "error", code: "not-allowed" }, { type: "start", field: "" }]);
    expect(s).toMatchObject({ listening: true, blocked: false, note: null });
  });

  test("a second start while listening changes nothing", () => {
    const a = run([{ type: "start", field: "a" }, { type: "result", transcript: "b" }]);
    expect(voiceReduce(a, { type: "start", field: "a b" })).toBe(a);
  });
});
