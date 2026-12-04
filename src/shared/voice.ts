// The composer's dictation rules (calodex_app#4104): ONE copy, so the web and iOS composers cannot
// disagree on what a tap does. Pure — no DOM, no RN. Each surface owns its recognizer and feeds it
// these events; whatever `text` says is what its field shows.
//
// A tap records the field as `base`; every result is `base`, one space, and the whole transcript so
// far, clipped to MAX_USER_LINE — and reaching the clip stops listening. ✕ (`cancel`) puts back
// exactly `base`; ✓ (`stop`) keeps the text, and so do typing, blur and leaving the screen (those
// dispatch `stop`, or `typed` for a keystroke). The recognizer runs continuous — a pause does not
// end it (VOICE_CONTINUOUS). The words are never sent by the mic.
import { MAX_USER_LINE } from "./contract.ts";

export type VoiceNote = "denied" | "nothing" | "unavailable" | null;

/** Recognizers run continuous: no silence timeout, a pause does not end the session. */
export const VOICE_CONTINUOUS = true;

export interface VoiceState {
  /** A session is running — the mic is the stop round. */
  listening: boolean;
  /** The last refusal was a permission — the mic is crossed out and the note names Settings. */
  blocked: boolean;
  /** The line under the composer, or none. */
  note: VoiceNote;
  /** The field as it was at the tap; ✕ restores exactly this. */
  base: string;
  /** The session's whole transcript so far. */
  heard: string;
  /** What the field shows. */
  text: string;
}

export const VOICE_IDLE: VoiceState = { listening: false, blocked: false, note: null, base: "", heard: "", text: "" };

export type VoiceEvent =
  /** The mic tapped while idle, with the field's current value — the caller starts the recognizer. */
  | { type: "start"; field: string }
  /** ✓, blur, or leaving the screen — the caller stops the recognizer; the text stays. */
  | { type: "stop" }
  /** ✕ — the caller stops the recognizer; the field goes back to `base`. */
  | { type: "cancel" }
  /** A recognition result: the WHOLE transcript so far, not a delta. */
  | { type: "result"; transcript: string }
  /** The recognizer's error code. */
  | { type: "error"; code: string }
  /** The session ended on its own. */
  | { type: "end" }
  /** A keystroke in the field. */
  | { type: "typed" }
  /** The composer sent — the next session starts from nothing. */
  | { type: "sent" };

export function voiceReduce(s: VoiceState, e: VoiceEvent): VoiceState {
  switch (e.type) {
    case "start":
      return s.listening ? s : { listening: true, blocked: false, note: null, base: e.field, heard: "", text: e.field };
    case "result": {
      // A late result after ✓/✕/typing must not rewrite a field the user now owns.
      if (!s.listening) return s;
      const heard = e.transcript.trim();
      const text = (s.base + (s.base && heard ? " " : "") + heard).slice(0, MAX_USER_LINE);
      return { ...s, heard, text, listening: text.length < MAX_USER_LINE };
    }
    case "stop":
      return s.listening ? { ...s, listening: false } : s;
    case "cancel":
      // Also after the session ended on an error: ✕ still means "put my field back", and clears the note.
      return { ...s, listening: false, note: null, text: s.base };
    case "typed":
      return { ...s, listening: false, note: null };
    case "sent":
      return VOICE_IDLE;
    case "end":
      // A session already resolved (✓, ✕, typing, an error, the clip) has said all it will; the
      // recognizer's own `end` arrives after and must not write over that. Ending on its own with
      // nothing heard is the quiet line.
      if (!s.listening) return s;
      return { ...s, listening: false, note: s.heard === "" ? "nothing" : null };
    case "error": {
      // Like `end`: a late error after ✓/✕/typing must not write a note over a finished session.
      if (!s.listening) return s;
      if (e.code === "aborted") return { ...s, listening: false };
      const note: VoiceNote =
        e.code === "not-allowed" ? "denied"
        : e.code === "no-speech" || e.code === "speech-timeout" ? "nothing"
        : "unavailable";
      return { ...s, listening: false, blocked: e.code === "not-allowed", note };
    }
  }
}
