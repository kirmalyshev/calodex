// The composer's mic (#570): the browser's own speech recognition.
//
// The button exists wherever `SpeechRecognition || webkitSpeechRecognition` exists (Kirill, 13 Oct:
// Chrome too) AND the server's `voice.input` switch is on — the caller gates on the profile's
// `voiceInputEnabled` (ieat-app#3494). The audio goes to the browser vendor — Google in Chrome,
// Apple in Safari — which the privacy page says. Where the API is absent the composer is the plain
// one, no button, no hint.
//
// The words land in the composer's own field and go out only when she presses Send; the mic never
// sends. A stopped or interrupted transcript stays in the field. Two switches below keep Kirill's
// open questions (#570) one-line flips.
import { shellCopyFor } from "../shared/app/shell-copy.ts";
import { LANG_TAG } from "../shared/lang.ts";
import { VOICE_CONTINUOUS, VOICE_IDLE, voiceReduce, type VoiceEvent, type VoiceNote, type VoiceState } from "../shared/voice.ts";
import { el, lang } from "./shell.ts";

/** Where the mic sits: in the send round's slot while the field is empty, or beside Send always. */
export const MIC_SLOT: "replaces-send" | "beside-send" = "replaces-send";
/** `true` withholds the button from Chromium-engine browsers (their audio goes to Google). Off by Kirill's call. */
export const MIC_SAFARI_ONLY = false;

interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}

function recognizer(): (new () => Recognition) | null {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
  if (ctor === null) return null;
  // MIC_SAFARI_ONLY: every Chromium-engine UA carries "Chrome", "Edg", "OPR", "Android" or "FxiOS"; Safari's has none.
  if (MIC_SAFARI_ONLY && /chrome|chromium|crios|fxios|edg|opr|android/i.test(navigator.userAgent)) return null;
  return ctor;
}

/**
 * Add the mic to a composer whose `send` sits in `field` (the chat's `sendInside` row).
 * `armed()` is true when Send has something to send (words or attachments) — the mic then gives
 * the slot back; `onChange` is the caller's own redraw (it must call `sync`). Returns `sync`, to
 * call whenever `armed()` changes, and `sent`, to call once the composer sent; `null` when there
 * is no mic.
 */
export function attachMic(o: {
  form: HTMLElement; field: HTMLElement; words: HTMLInputElement | HTMLTextAreaElement; send: HTMLButtonElement;
  armed: () => boolean; onChange: () => void;
}): { sync: () => void; sent: () => void } | null {
  const Ctor = recognizer();
  if (Ctor === null) return null;
  const { form, field, words, send } = o;
  const t = () => shellCopyFor(lang);
  const mic = el("button", "ib vmic") as HTMLButtonElement;
  mic.type = "button";
  const glyph = el("i", "ico i-mic");
  mic.append(glyph);
  const dot = el("i", "vmic-dot");
  dot.hidden = true;
  const note = el("div", "comp-note vmic-note");
  note.setAttribute("role", "status");
  note.hidden = true;
  field.append(dot, mic);
  field.classList.toggle("beside", MIC_SLOT === "beside-send");
  form.append(note);

  const placeholder = words.placeholder;
  // The rules are `@eait/shared`'s `voiceReduce` (calodex_app#4104), the same ones iOS follows;
  // this file only wires the browser's recognizer to them and draws the result.
  let rec: Recognition | null = null;
  let state: VoiceState = VOICE_IDLE;
  const notes: Record<Exclude<VoiceNote, null>, () => string> = {
    denied: () => t().composerMicDenied,
    nothing: () => t().composerMicNothing,
    unavailable: () => t().composerMicUnavailable,
  };

  const sync = (): void => {
    const listening = state.listening;
    if (MIC_SLOT === "replaces-send") {
      const sending = !listening && o.armed();
      mic.hidden = sending;
      send.hidden = !sending;
    }
    mic.classList.toggle("p", listening);
    glyph.className = `ico i-${listening ? "stop" : state.blocked ? "mic-off" : "mic"}`;
    mic.setAttribute("aria-label", listening ? t().composerMicStop : state.blocked ? t().composerMicBlocked : t().composerMic);
    dot.hidden = !listening;
    field.classList.toggle("listening", listening);
    words.placeholder = listening && words.value === "" ? t().composerListening : placeholder;
    note.textContent = state.note === null ? "" : notes[state.note]();
    note.hidden = state.note === null;
  };
  const dispatch = (e: VoiceEvent): void => {
    const was = state;
    state = voiceReduce(state, e);
    if (state === was) return;
    if (state.text !== was.text) words.value = state.text;
    // The reducer ended the session (✓, ✕, typing, the clip): the recognizer follows.
    if (was.listening && !state.listening && rec !== null) { const r = rec; rec = null; r.stop(); }
    o.onChange();
  };
  const start = (): void => {
    const r = new Ctor();
    r.lang = LANG_TAG[lang];
    r.interimResults = true;
    r.continuous = VOICE_CONTINUOUS;
    r.onresult = (e) => {
      if (rec !== r) return;
      // A redraw that came from no route change (the `online` re-render) left this composer behind.
      if (!form.isConnected) { stop(); return; }
      // Continuous: one segment per phrase. Chrome leads each later one with a space, an on-device
      // engine may not, so every segment is trimmed and joined with exactly one.
      const segments = Array.from(e.results, (x) => (x[0]?.transcript ?? "").trim()).filter((x) => x !== "");
      dispatch({ type: "result", transcript: segments.join(" ") });
    };
    r.onerror = (e) => { if (rec === r) { rec = null; dispatch({ type: "error", code: e.error }); } };
    r.onend = () => { if (rec === r) { rec = null; dispatch({ type: "end" }); } };
    rec = r;
    dispatch({ type: "start", field: words.value });
    try { r.start(); } catch (err) { console.error(err); rec = null; dispatch({ type: "error", code: "start-failed" }); }
  };
  const stop = (): void => dispatch({ type: "stop" });

  // The press must not take focus from the field: its blur would stop listening first, and the
  // click would then read "not listening" and start again instead of stopping.
  mic.addEventListener("mousedown", (e) => e.preventDefault());
  mic.addEventListener("click", () => (state.listening ? stop() : start()));
  // Typing, blur and leaving the screen stop listening and keep what is there.
  words.addEventListener("input", () => dispatch({ type: "typed" }));
  words.addEventListener("blur", stop);
  words.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") stop(); });
  // Any route change redraws the composer, `#/chat?focus=` included: this one is leaving.
  const leave = (): void => { removeEventListener("hashchange", leave); stop(); };
  addEventListener("hashchange", leave);
  sync();
  return { sync, sent: () => dispatch({ type: "sent" }) };
}
