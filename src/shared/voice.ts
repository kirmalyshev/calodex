// The composer's dictation rules (calodex_app#4104): ONE copy, so the web and iOS composers cannot
// disagree on what a tap does. Pure — no DOM, no RN. Each surface owns its recognizer and feeds it
// these events; whatever `text` says is what its field shows.
//
// A tap records the field as `base` and opens `starting` under a NEW attempt id; the recognizer's
// own `started` answer moves that attempt to `listening`. Every recognizer event carries its attempt,
// so an `end` or `error` from an aborted session cannot resolve the session started after it. A
// result is valid in either active phase — event order across a native bridge is not a proof the
// `started` event arrived first — but only `started` moves the phase. Every result is `base`, one
// space, and the whole transcript so far, clipped to MAX_USER_LINE — and reaching the clip ends the
// session. ✕ (`cancel`) puts back exactly `base`; ✓ (`stop`) keeps the text, and so do typing,
// leaving the screen, blur and the keyboard hiding. Blur/keyboard are `interrupt`: they end the
// attempt in either active phase, except while the surface's own OS permission prompt is asking —
// that prompt's blur and keyboard hide are the prompt's, not the user's leaving. The recognizer runs
// continuous — a pause does not end it (VOICE_CONTINUOUS). The words are never sent by the mic.
import { MAX_USER_LINE } from "./contract.ts";

export type VoiceNote = "denied" | "nothing" | "unavailable" | null;

/** Recognizers run continuous: no silence timeout, a pause does not end the session. */
export const VOICE_CONTINUOUS = true;

/** The one session state value: idle, the tap's wait for the recognizer, or recognition itself. */
export type VoicePhase = "idle" | "starting" | "listening";

interface VoiceFields {
  /** The latest attempt ever opened. Idle keeps it, so a later attempt can never reuse an old id. */
  attempt: number;
  /** The field as it was at the tap; ✕ restores exactly this. */
  base: string;
  /** The session's whole transcript so far. */
  heard: string;
  /** What the field shows. */
  text: string;
}

/** The one session state value. The resolution's data exists only on idle, the phase that owns it. */
export type VoiceState =
  | (VoiceFields & {
      phase: "idle";
      /** The last refusal was a permission — the mic is crossed out and the note names Settings. */
      blocked: boolean;
      /** The line under the composer, or none. */
      note: VoiceNote;
    })
  | (VoiceFields & {
      phase: "starting";
      /** The surface's own OS permission prompt is showing; its focus side effects are not the user leaving. */
      asking: boolean;
    })
  | (VoiceFields & { phase: "listening" });

export const VOICE_IDLE: VoiceState = { phase: "idle", attempt: 0, blocked: false, note: null, base: "", heard: "", text: "" };

/** Whether the composer is owned by a voice session — the tap's wait counts, because the row is already the listening row. */
export const voiceActive = (s: VoiceState): boolean => s.phase !== "idle";

export type VoiceEvent =
  /** The mic tapped while idle, with the field's current value — the caller starts the recognizer.
      `asking` is true only for the surface's own OS permission prompt (the web has none and passes false). */
  | { type: "start"; field: string; asking: boolean }
  /** The recognizer answered that capture started. */
  | { type: "started"; attempt: number }
  /** ✓ or leaving the screen — the caller stops the recognizer; the text stays. */
  | { type: "stop" }
  /** ✕ — the caller stops the recognizer; the field goes back to `base`. */
  | { type: "cancel" }
  /** Blur or the keyboard hiding: the attempt ends, in either active phase unless `starting` is still asking. */
  | { type: "interrupt" }
  /** A recognition result: the WHOLE transcript so far, not a delta. */
  | { type: "result"; attempt: number; transcript: string }
  /** The recognizer's error code. */
  | { type: "error"; attempt: number; code: string }
  /** The session ended on its own. */
  | { type: "end"; attempt: number }
  /** A keystroke in the field. */
  | { type: "typed" }
  /** The composer sent — the next session starts from nothing. */
  | { type: "sent" };

type VoiceTable = {
  [K in VoicePhase]: {
    [T in VoiceEvent["type"]]?: (
      state: VoiceState,
      event: Extract<VoiceEvent, { type: T }>,
    ) => VoiceState;
  };
};

type VoiceIdle = Extract<VoiceState, { phase: "idle" }>;

const idle = (s: VoiceState, patch: Partial<VoiceIdle> = {}): VoiceState => ({
  phase: "idle",
  attempt: s.attempt,
  base: s.base,
  heard: s.heard,
  text: s.text,
  blocked: s.phase === "idle" ? s.blocked : false,
  note: s.phase === "idle" ? s.note : null,
  ...patch,
});
const current = (s: VoiceState, attempt: number): boolean => s.attempt === attempt;

const result = (s: VoiceState, e: { attempt: number; transcript: string }): VoiceState => {
  if (!current(s, e.attempt)) return s;
  const heard = e.transcript.trim();
  const text = (s.base + (s.base && heard ? " " : "") + heard).slice(0, MAX_USER_LINE);
  return text.length < MAX_USER_LINE ? { ...s, heard, text } : idle({ ...s, heard }, { text });
};

const end = (s: VoiceState, e: { attempt: number }): VoiceState => {
  if (!current(s, e.attempt)) return s;
  return idle(s, { note: s.heard === "" ? "nothing" : null });
};

const error = (s: VoiceState, e: { attempt: number; code: string }): VoiceState => {
  if (!current(s, e.attempt)) return s;
  if (e.code === "aborted") return idle(s);
  const note: VoiceNote =
    e.code === "not-allowed" ? "denied"
    : e.code === "no-speech" || e.code === "speech-timeout" ? "nothing"
    : "unavailable";
  return idle(s, { blocked: e.code === "not-allowed", note });
};

const cancel = (s: VoiceState): VoiceState => idle(s, { note: null, text: s.base });
const typed = (s: VoiceState): VoiceState => idle(s, { note: null });
const sent = (s: VoiceState): VoiceState => ({ ...VOICE_IDLE, attempt: s.attempt });
const stop = (s: VoiceState): VoiceState => idle(s);

/** The one transition table. An unlisted pair — or a recognizer event of another attempt — is refused. */
const VOICE_TABLE: VoiceTable = {
  idle: {
    start: (s, e) => ({
      phase: "starting", attempt: s.attempt + 1, asking: e.asking,
      base: e.field, heard: "", text: e.field,
    }),
    // An error resolves the session but not the field: ✕ is still allowed to mean "put it back".
    cancel,
    typed,
    sent,
  },
  starting: {
    started: (s, e) => (current(s, e.attempt)
      ? { phase: "listening", attempt: s.attempt, base: s.base, heard: s.heard, text: s.text }
      : s),
    result,
    error,
    end,
    stop,
    cancel,
    typed,
    sent,
    interrupt: (s) => (s.phase === "starting" && s.asking ? s : stop(s)),
  },
  listening: {
    result,
    error,
    end,
    stop,
    cancel,
    typed,
    sent,
    interrupt: stop,
  },
};

export function voiceReduce(s: VoiceState, e: VoiceEvent): VoiceState {
  const move = VOICE_TABLE[s.phase][e.type] as ((state: VoiceState, event: VoiceEvent) => VoiceState) | undefined;
  return move ? move(s, e) : s;
}
