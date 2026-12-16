// The composers' mic (#570; on-device only, calodex_app#4105): the browser's own speech recognition,
// told to stay on the device (`processLocally`).
//
// The button exists only where BOTH hold: the server's `voice.input` switch — the caller gates on
// the profile's `voiceInputOnDevice` — and `SpeechRecognition.available({ langs, processLocally:
// true })` answering "available", i.e. the language pack is already on the machine (Chrome/Edge).
// "downloadable", "downloading", "unavailable", or no `available` at all (Safari, every mobile
// browser, Firefox) is the plain composer: no button, no hint, no install prompt.
//
// The words land in the composer's own field and go out only when she presses Send; the mic never
// sends. Empty field: the mic takes Send's slot; words typed: it sits left of Send. Listening: ✕ in
// the paperclip's slot, a waveform, ✓ in Send's slot (the boards `web-chat-voice-*`).
//
// The web mic is gated on on-device availability
// (SpeechRecognition.available({langs, processLocally:true}) === "available"), never on the user
// agent. Any browser that can transcribe on the device shows it (Android Chrome included, if it
// ever answers available); none that would send audio to a server does. Intent: audio never
// reaches a server.
//
// The waveform follows the input level: once the recognizer's `onstart` says the permission is
// granted, `getUserMedia` feeds an `AnalyserNode` that drives the six bars (Chrome and Edge keep one
// `microphone` permission per origin, so this asks nothing new). The audio stays in the page — no
// recorder, no upload — and every track and the `AudioContext` close when the session ends. A
// rejected `getUserMedia` or `prefers-reduced-motion` leaves the bars static.
import { shellCopyFor } from "../shared/app/shell-copy.ts";
import { LANG_TAG } from "../shared/lang.ts";
import { VOICE_CONTINUOUS, VOICE_IDLE, voiceActive, voiceReduce, type VoiceEvent, type VoiceNote, type VoiceState } from "../shared/voice.ts";
import { el, lang } from "./shell.ts";

interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; processLocally: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void; stop(): void;
}
interface RecognitionCtor {
  new (): Recognition;
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
}

/** The recognizer, once its on-device pack for `tag` is installed; null otherwise. */
async function onDeviceRecognizer(tag: string): Promise<RecognitionCtor | null> {
  const w = window as unknown as Record<string, RecognitionCtor | undefined>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
  if (ctor === null || typeof ctor.available !== "function") return null;
  try {
    return (await ctor.available({ langs: [tag], processLocally: true })) === "available" ? ctor : null;
  } catch (err) { console.error(err); return null; }
}

/**
 * Add the mic to a composer whose `send` sits inside `.cfield` (Chat and Home alike, calodex_app#4350).
 * `add` is the paperclip (Chat) the ✕ takes the slot of; the ✕ goes in front of the field. `armed()`
 * is true when Send has something to send (words or attachments); `onChange` is the caller's own
 * redraw (it must call `sync`). Returns `sync`, to call whenever `armed()` changes, and `sent`, to
 * call once the composer sent. The mic appears once the on-device check answers "available", never before.
 */
export function attachMic(o: {
  form: HTMLElement; field: HTMLElement; words: HTMLInputElement | HTMLTextAreaElement; send: HTMLButtonElement;
  add?: HTMLElement;
  armed: () => boolean; onChange?: () => void;
  /** The field's resting placeholder, read fresh on every sync — Chat's changes with its focus (#4336). */
  placeholder?: () => string;
  /** When this answers false the mic is gone and any session is stopped — a locked composer owns no mic. */
  enabled?: () => boolean;
}): { sync: () => void; sent: () => void } {
  let Ctor: RecognitionCtor | null = null;
  const { form, field, words, send } = o;
  const t = () => shellCopyFor(lang);
  const mic = el("button", "ib vmic") as HTMLButtonElement;
  mic.type = "button";
  const glyph = el("i", "ico i-mic");
  mic.append(glyph);
  const cancel = el("button", "ib vmic-x") as HTMLButtonElement;
  cancel.type = "button";
  cancel.append(el("i", "ico i-x"));
  cancel.hidden = true;
  const wave = el("span", "vmic-wave");
  wave.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 6; i++) wave.append(el("i", ""));
  wave.hidden = true;
  const note = el("div", "comp-note vmic-note");
  note.setAttribute("role", "status");
  note.hidden = true;
  void onDeviceRecognizer(LANG_TAG[lang]).then((c) => {
    if (c === null) return;
    Ctor = c;
    // The mic sits left of Send inside `.cfield`; the waveform leads the field.
    send.before(mic);
    field.before(cancel);
    words.before(wave);
    form.append(note);
    sync();
  });

  // The level meter: one per session, torn down with it.
  const SHAPE = [0.3, 0.7, 1, 0.55, 0.8, 0.4];
  let meter: { stream: MediaStream; ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null = null;
  let meterSession = 0;
  const stopMeter = (): void => {
    meterSession++;
    if (meter !== null) {
      clearInterval(meter.timer);
      for (const track of meter.stream.getTracks()) track.stop();
      meter.ctx.close().catch((err: unknown) => console.warn("voice: closing the level meter", err));
      meter = null;
    }
    for (const bar of wave.children) (bar as HTMLElement).style.height = "";
  };
  const startMeter = (): void => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || navigator.mediaDevices?.getUserMedia === undefined) return;
    const session = meterSession;
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      // The session ended while the stream was being opened: close it, draw nothing.
      if (session !== meterSession || state.phase !== "listening") { for (const track of stream.getTracks()) track.stop(); return; }
      let ctx: AudioContext | null = null;
      let analyser: AnalyserNode;
      try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        ctx.createMediaStreamSource(stream).connect(analyser);
        // Created after an await, a context may start suspended: the bars would stay flat.
        void ctx.resume().catch(() => {});
      } catch (err) {
        // No audio graph: close what was opened, keep the bars static, keep dictating.
        console.warn("voice: no level meter", err);
        for (const track of stream.getTracks()) track.stop();
        ctx?.close().catch(() => {});
        return;
      }
      const buf = new Uint8Array(analyser.fftSize);
      const bars = [...wave.children] as HTMLElement[];
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        bars.forEach((bar, i) => { bar.style.height = `${Math.round(8 + 12 * level * SHAPE[i]!)}px`; });
      }, 60);
      meter = { stream, ctx, timer };
    }, (err) => {
      // No stream (a refusal, no device): the bars stay as drawn and dictation goes on.
      console.warn("voice: no level meter", err);
    });
  };

  const initialPlaceholder = words.placeholder;
  const restingPlaceholder = (): string => o.placeholder?.() ?? initialPlaceholder;
  // The rules are `@eait/shared`'s `voiceReduce` (calodex_app#4104), the same ones iOS follows;
  // this file only wires the browser's recognizer to them and draws the result.
  let rec: Recognition | null = null;
  let state: VoiceState = VOICE_IDLE;
  const notes: Record<Exclude<VoiceNote, null>, () => string> = {
    denied: () => t().composerMicDenied,
    nothing: () => t().composerMicNothing,
    unavailable: () => t().composerMicUnavailable,
  };

  const enabled = (): boolean => o.enabled?.() ?? true;
  // The two control pairs (paperclip↔✕, mic/Send↔✓) crossfade in place: both members share the
  // slot, one fading out as the other fades in. `hidden` would kill the transition, so a fading
  // control stays in the tree behind `.vhidden` (opacity 0 + visibility hidden); everything else
  // — the waveform, the note — still uses `hidden`.
  const overlap = new Set<HTMLElement>([send, mic, ...(o.add !== undefined ? [o.add, cancel] : [])]);
  const show = (b: HTMLElement, visible: boolean): void => {
    if (!overlap.has(b)) { b.hidden = !visible; return; }
    b.hidden = false;
    b.classList.toggle("vhidden", !visible);
  };

  const sync = (): void => {
    if (Ctor === null) return;
    // A locked composer (a meal updating) owns no mic: end a running session before drawing.
    if (!enabled() && voiceActive(state)) dispatch({ type: "stop" });
    const session = voiceActive(state);
    const active = enabled();
    const armed = o.armed();
    // The slot is never empty (v-rv1106, as iOS does): a locked composer shows Send DISABLED
    // rather than nothing, so the lock reads as a locked send instead of a missing control.
    show(send, !session && (armed || !active));
    if (o.add !== undefined) show(o.add, !session);
    show(cancel, session);
    cancel.setAttribute("aria-label", t().composerMicCancel);
    // Words typed: the mic sits left of Send; empty: it takes Send's slot; a session: it IS the ✓.
    field.classList.toggle("beside", armed && !session && active);
    // Send's accent: each screen's `arm` sets the same; kept in sync here after dictation too.
    field.classList.toggle("on", armed);
    const blocked = state.phase === "idle" && state.blocked;
    const noteKind = state.phase === "idle" ? state.note : null;
    mic.classList.toggle("p", session);
    glyph.className = `ico i-${session ? "check" : blocked ? "mic-off" : "mic"}`;
    mic.setAttribute("aria-label", session ? t().composerMicStop : blocked ? t().composerMicBlocked : t().composerMic);
    mic.disabled = !active;
    show(mic, active);
    wave.hidden = !session;
    field.classList.toggle("listening", session);
    words.placeholder = session && words.value === "" ? t().composerListening : restingPlaceholder();
    note.textContent = noteKind === null ? "" : notes[noteKind]();
    note.hidden = noteKind === null;
  };
  const dispatch = (e: VoiceEvent): VoiceState => {
    const was = state;
    state = voiceReduce(state, e);
    if (state === was) return state;
    if (state.text !== was.text) words.value = state.text;
    // The reducer ended the session (✓, ✕, typing, the clip): the recognizer follows.
    if (voiceActive(was) && !voiceActive(state) && rec !== null) { const r = rec; rec = null; r.stop(); }
    if (was.phase === "listening" && state.phase !== "listening") stopMeter();
    (o.onChange ?? sync)();
    return state;
  };
  const start = (): void => {
    if (Ctor === null || !enabled()) return;
    const r = new Ctor();
    const opened = dispatch({ type: "start", field: words.value, asking: false });
    if (opened.phase !== "starting") return;
    const attempt = opened.attempt;
    r.lang = LANG_TAG[lang];
    r.interimResults = true;
    r.continuous = VOICE_CONTINUOUS;
    r.processLocally = true;
    r.onresult = (e) => {
      if (rec !== r) return;
      // A redraw that came from no route change (the `online` re-render) left this composer behind.
      if (!form.isConnected) { stop(); return; }
      // Continuous: one segment per phrase. Chrome leads each later one with a space, an on-device
      // engine may not, so every segment is trimmed and joined with exactly one.
      const segments = Array.from(e.results, (x) => (x[0]?.transcript ?? "").trim()).filter((x) => x !== "");
      dispatch({ type: "result", attempt, transcript: segments.join(" ") });
    };
    r.onstart = () => { if (rec === r) {
      if (!form.isConnected || !form.contains(document.activeElement)) { stop(); return; }
      const next = dispatch({ type: "started", attempt });
      if (next.phase === "listening") startMeter();
    } };
    r.onerror = (e) => { if (rec === r) { rec = null; dispatch({ type: "error", attempt, code: e.error }); } };
    r.onend = () => { if (rec === r) { rec = null; dispatch({ type: "end", attempt }); } };
    rec = r;
    // Esc and blur live on the field: a session started with focus elsewhere must still answer them.
    words.focus();
    try { r.start(); } catch (err) { console.error(err); rec = null; dispatch({ type: "error", attempt, code: "start-failed" }); }
  };
  const stop = (): void => { dispatch({ type: "stop" }); };
  const interrupt = (): void => { dispatch({ type: "interrupt" }); };

  // The press must not take focus from the field: its blur would stop listening first, and the
  // click would then read "not listening" and start again instead of stopping.
  mic.addEventListener("mousedown", (e) => e.preventDefault());
  mic.addEventListener("click", () => (voiceActive(state) ? stop() : start()));
  // ✕ is the ONE way to cancel: the field goes back to what it held at the tap.
  cancel.addEventListener("mousedown", (e) => e.preventDefault());
  cancel.addEventListener("click", () => dispatch({ type: "cancel" }));
  // Typing, blur and leaving the screen stop listening and keep what is there.
  words.addEventListener("input", () => { dispatch({ type: "typed" }); sync(); });
  // …except a blur onto the row's own ✕ or ✓: Shift+Tab to ✕ must reach it still listening.
  words.addEventListener("blur", (e) => { const to = (e as FocusEvent).relatedTarget; if (to !== cancel && to !== mic) interrupt(); });
  // Sending (Enter while listening included) ends the session first, so nothing heard after the
  // press lands in a field the send is about to clear. Capture: before the composer's own submit.
  form.addEventListener("submit", stop, { capture: true });
  words.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") stop(); });
  // Any route change redraws the composer, `#/chat?focus=` included: this one is leaving.
  const leave = (): void => { removeEventListener("hashchange", leave); stop(); };
  addEventListener("hashchange", leave);
  sync();
  return { sync, sent: () => { dispatch({ type: "sent" }); sync(); } };
}
