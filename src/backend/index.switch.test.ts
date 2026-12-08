// `--switch <key>` (calodex_app#4126): turns a switch on at boot through the engine's own
// `saveSwitch`, so the a11y walk and the Maestro flows can reach `voice.input` on a demo backend
// without a staff bearer. Spawns the real server, as shutdown.test.ts does.

import { expect, test } from "bun:test";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "index.ts");

// The shell minus its own EAIT__BACKEND__* settings: a child reads only what each test names.
const SHELL_ENV: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith("EAIT__BACKEND__")) as [string, string][],
);

// A real-store boot needs every variable loadConfig requires. The guards under test exit before any
// connection, so these dummies are never used.
const REAL_STORE_ENV: Record<string, string> = {
  ...SHELL_ENV,
  EAIT__BACKEND__DATABASE_URL: "postgres://x@127.0.0.1:1/x",
  EAIT__BACKEND__LLM_API_KEY: "dummy-not-used",
};

async function listenBase(p: ReturnType<typeof Bun.spawn>): Promise<string | null> {
  if (p.stdout === undefined || typeof p.stdout === "number") throw new Error("the server stdout was not piped");
  const reader = p.stdout.getReader();
  const decoder = new TextDecoder();
  let out = "";
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      Bun.sleep(deadline - Date.now()).then(() => "timeout" as const),
    ]);
    if (chunk === "timeout" || chunk.done) return null;
    out += decoder.decode(chunk.value, { stream: true });
    const listening = out.match(/\[eait\] listening on http:\/\/\S+:(\d+)/);
    if (listening) return `http://127.0.0.1:${listening[1]}`;
  }
  return null;
}

function spawn(args: string[], env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", ENTRY, ...args], {
    // Port zero is the operating system's own free-port allocation. A random high port is a
    // collision waiting for a parallel CI worker; the listener's banner is the test's way back.
    env: { ...SHELL_ENV, EAIT__BACKEND__PORT: "0", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { p, listening: listenBase(p) };
}

async function requireBase(handle: ReturnType<typeof spawn>): Promise<string> {
  const base = await handle.listening;
  if (base !== null) return base;
  try { handle.p.kill("SIGTERM"); } catch { /* already exited */ }
  await handle.p.exited.catch(() => 1);
  const stderr = await new Response(handle.p.stderr).text();
  throw new Error(`the server never printed its listener; stderr: ${stderr}`);
}

async function voiceInputOfNewAccount(base: string): Promise<boolean> {
  const device = await fetch(base + "/v1/auth/device", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
  });
  const { token } = (await device.json()) as { token: string };
  const profile = await fetch(base + "/v1/profile", { headers: { authorization: `Bearer ${token}` } });
  return ((await profile.json()) as { voiceInputOnDevice: boolean }).voiceInputOnDevice;
}

test("--switch voice.input: a new account's profile has voiceInputOnDevice true", async () => {
  const server = spawn(["--demo", "--switch", "voice.input"]);
  const { p } = server;
  try {
    expect(await voiceInputOfNewAccount(await requireBase(server))).toBe(true);
  } finally {
    p.kill("SIGTERM");
    await p.exited;
  }
}, 20_000);

test("without --switch the same demo answers voiceInputOnDevice false (the control)", async () => {
  const server = spawn(["--demo"]);
  const { p } = server;
  try {
    expect(await voiceInputOfNewAccount(await requireBase(server))).toBe(false);
  } finally {
    p.kill("SIGTERM");
    await p.exited;
  }
}, 20_000);

test("--switch with a key the store does not know exits non-zero before serving", async () => {
  const { p } = spawn(["--demo", "--switch", "no.such.switch"]);
  expect(await p.exited).not.toBe(0);
  expect(await new Response(p.stderr).text()).toContain("unknown switch");
}, 20_000);

test("--switch on a real store refuses a non-loopback host", async () => {
  const { p } = spawn(["--switch", "voice.input"], { ...REAL_STORE_ENV, EAIT__BACKEND__HOST: "0.0.0.0" });
  expect(await p.exited).toBe(1);
  expect(await new Response(p.stderr).text()).toContain("bind loopback only");
}, 20_000);

test("--switch is repeatable: both named keys are on in the profile", async () => {
  const server = spawn(["--demo", "--switch", "voice.input", "--switch", "paywall.exit-offer.ios"]);
  const { p } = server;
  try {
    const base = await requireBase(server);
    const device = await fetch(base + "/v1/auth/device", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    });
    const { token } = (await device.json()) as { token: string };
    const profile = await fetch(base + "/v1/profile", { headers: { authorization: `Bearer ${token}` } });
    const body = (await profile.json()) as { voiceInputOnDevice: boolean; exitOfferEnabled: { ios: boolean } };
    expect(body.voiceInputOnDevice).toBe(true);
    expect(body.exitOfferEnabled.ios).toBe(true); // the second key, read back through the same response
  } finally {
    p.kill("SIGTERM");
    await p.exited;
  }
}, 20_000);

test("--switch on a real store accepts a loopback host (the guard does not refuse it)", async () => {
  const { p } = spawn(["--switch", "voice.input"], { ...REAL_STORE_ENV, EAIT__BACKEND__HOST: "127.0.0.1" });
  await Bun.sleep(2000);
  p.kill("SIGTERM");
  await p.exited;
  expect(await new Response(p.stderr).text()).not.toContain("bind loopback only");
}, 20_000);
