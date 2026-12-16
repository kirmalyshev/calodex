// Voice composer lifecycle (calodex_app#4336, WEB-9/WEB-10): the mic reads the composer's
// placeholder and lock state through getters, so a job landing or a focus change cannot leave it
// open in a locked box or overwrite Chat's per-state prompt with a stale snapshot.
import { describe, expect, it } from "bun:test";
import { attachMic } from "../voice.ts";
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
    expect(voice).toMatch(/const opened = dispatch\(\{ type: "start", field: words\.value, asking: false \}\);/);
    expect(voice).toMatch(/const attempt = opened\.attempt;/);
    expect(voice).toContain('dispatch({ type: "started", attempt })');
    expect(voice).toContain('dispatch({ type: "result", attempt, transcript: segments.join(" ") })');
    expect(voice).toContain('dispatch({ type: "error", attempt, code: e.error })');
    expect(voice).toContain('dispatch({ type: "end", attempt })');
  });

  it("draws the listening row from the tap, while the level meter waits for listening", () => {
    expect(voice).toContain("voiceActive");
    expect(voice).toMatch(/if \(session !== meterSession \|\| state\.phase !== "listening"\)/);
    expect(voice).toMatch(/r\.onstart = \(\) => \{ if \(rec === r\) \{\s*if \(!form\.isConnected \|\| !form\.contains\(document\.activeElement\)\) \{ stop\(\); return; \}\s*const next = dispatch\(\{ type: "started", attempt \}\);\s*if \(next\.phase === "listening"\) startMeter\(\);\s*\} \};/);
  });

  it("blur is the reducer's interrupt, which ends either active phase", () => {
    expect(voice).toContain('dispatch({ type: "interrupt" })');
    expect(voice).toMatch(/words\.addEventListener\("blur", \(e\) => \{ const to = \(e as FocusEvent\)\.relatedTarget; if \(to !== cancel && to !== mic\) interrupt\(\); \}\)/);
  });
});


// A small DOM sufficient for attachMic's wiring: the behaviour being pinned here is which
// recognizer and meter calls happen, not layout.
class FakeElement {
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Array<(e: never) => void>>();
  className = "";
  textContent = "";
  hidden = false;
  disabled = false;
  type = "";
  value = "";
  placeholder = "";
  isConnected = true;

  constructor(readonly tagName: string, private readonly owner: FakeDocument) {}

  get classList() {
    return { toggle: () => {} };
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  before(node: FakeElement): void {
    if (this.parentNode === null) throw new Error("before() without a parent");
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 0, node);
    node.parentNode = this.parentNode;
  }

  setAttribute(): void {}
  addEventListener(type: string, listener: (e: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type: string, event: object = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault: () => {}, ...event } as never);
  }
  focus(): void { this.owner.activeElement = this; }
  contains(node: FakeElement | null): boolean {
    for (let at = node; at !== null; at = at.parentNode) if (at === this) return true;
    return false;
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  readonly documentElement = new FakeElement("html", this);
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static async available(): Promise<string> { return "available"; }
  lang = "";
  interimResults = false;
  continuous = false;
  processLocally = false;
  onresult: unknown = null;
  onerror: unknown = null;
  onend: unknown = null;
  onstart: (() => void) | null = null;
  started = false;
  stops = 0;
  constructor() { FakeRecognition.instances.push(this); }
  start(): void { this.started = true; }
  stop(): void { this.stops += 1; }
}

async function voiceHarness() {
  FakeRecognition.instances = [];
  const names = ["document", "window", "navigator", "matchMedia", "addEventListener", "removeEventListener"];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const document = new FakeDocument();
  let getUserMediaCalls = 0;
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("document", document);
  define("window", { SpeechRecognition: FakeRecognition });
  define("navigator", { language: "en", mediaDevices: { getUserMedia: () => { getUserMediaCalls += 1; return new Promise(() => {}); } } });
  define("matchMedia", () => ({ matches: false }));
  define("addEventListener", () => {});
  define("removeEventListener", () => {});

  const restore = () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  };
  const form = document.createElement("form");
  const field = document.createElement("div");
  const words = document.createElement("textarea");
  const send = document.createElement("button");
  const outside = document.createElement("input");
  field.append(words, send);
  form.append(field);
  let mic: FakeElement | undefined;
  let attached = false;
  try {
    attachMic({
      form: form as unknown as HTMLElement,
      field: field as unknown as HTMLElement,
      words: words as unknown as HTMLTextAreaElement,
      send: send as unknown as HTMLButtonElement,
      armed: () => false,
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const all = (node: FakeElement): FakeElement[] => [node, ...node.children.flatMap(all)];
    mic = all(form).find((node) => node.className === "ib vmic");
    if (!mic) throw new Error("the mic never attached");
    attached = true;
  } finally {
    if (!attached) restore();
  }
  return { document, form, words, mic, outside, restore, recognition: () => FakeRecognition.instances[0]!, getUserMediaCalls: () => getUserMediaCalls };
}

describe("the voice composer's browser behaviour (#4378)", () => {
  it("a blur while starting stops the recognizer, whose late start never opens the meter", async () => {
    const h = await voiceHarness();
    try {
      h.mic.dispatch("click");
      const r = h.recognition();
      expect(r.started).toBe(true);
      h.words.dispatch("blur", { relatedTarget: null });
      expect(r.stops).toBe(1);
      r.onstart?.();
      expect(h.getUserMediaCalls()).toBe(0);
    } finally {
      h.restore();
    }
  });

  it("a composer dropped before the recognizer answers stops it before the meter", async () => {
    const h = await voiceHarness();
    try {
      h.mic.dispatch("click");
      const r = h.recognition();
      h.form.isConnected = false;
      r.onstart?.();
      expect(r.stops).toBe(1);
      expect(h.getUserMediaCalls()).toBe(0);
    } finally {
      h.restore();
    }
  });

  it("focus outside the composer when the recognizer answers stops it before the meter", async () => {
    const h = await voiceHarness();
    try {
      h.mic.dispatch("click");
      const r = h.recognition();
      h.document.activeElement = h.outside;
      r.onstart?.();
      expect(r.stops).toBe(1);
      expect(h.getUserMediaCalls()).toBe(0);
    } finally {
      h.restore();
    }
  });

  it("focus inside the composer when the recognizer answers still opens the meter", async () => {
    const h = await voiceHarness();
    try {
      h.mic.dispatch("click");
      const r = h.recognition();
      r.onstart?.();
      expect(r.stops).toBe(0);
      expect(h.getUserMediaCalls()).toBe(1);
    } finally {
      h.restore();
    }
  });
});
