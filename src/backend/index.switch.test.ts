// `--switch <key>` (calodex_app#4126): turns a switch on at boot through the engine's own
// `saveSwitch`, so the a11y walk and the Maestro flows can reach `voice.input` on a demo backend
// without a staff bearer. Spawns the real server, as shutdown.test.ts does.

import { expect, test } from "bun:test";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "index.ts");
// A real-store boot needs a URL to pass config; the guards under test exit before any connection.
const REAL_STORE_ENV = { EAIT__BACKEND__DATABASE_URL: "postgres://x@127.0.0.1:1/x" };

function spawn(args: string[], env: Record<string, string> = {}, port = 30000 + Math.floor(Math.random() * 20000)) {
  const p = Bun.spawn(["bun", ENTRY, ...args], {
    env: { ...process.env, EAIT__BACKEND__PORT: String(port), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { p, base: `http://127.0.0.1:${port}` };
}

async function waitUp(base: string): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    if (await fetch(base + "/health").then((r) => r.status === 200, () => false)) return true;
    await Bun.sleep(50);
  }
  return false;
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
  const { p, base } = spawn(["--demo", "--switch", "voice.input"]);
  try {
    expect(await waitUp(base)).toBe(true);
    expect(await voiceInputOfNewAccount(base)).toBe(true);
  } finally {
    p.kill("SIGTERM");
    await p.exited;
  }
}, 20_000);

test("without --switch the same demo answers voiceInputOnDevice false (the control)", async () => {
  const { p, base } = spawn(["--demo"]);
  try {
    expect(await waitUp(base)).toBe(true);
    expect(await voiceInputOfNewAccount(base)).toBe(false);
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

// Only the first key has a profile field; the second is checked by the boot not exiting.
test("--switch is repeatable: the first of two keys is on, and the boot does not refuse the second", async () => {
  const { p, base } = spawn(["--demo", "--switch", "voice.input", "--switch", "paywall.promo.newyear"]);
  try {
    expect(await waitUp(base)).toBe(true);
    const device = await fetch(base + "/v1/auth/device", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    });
    const { token } = (await device.json()) as { token: string };
    const profile = await fetch(base + "/v1/profile", { headers: { authorization: `Bearer ${token}` } });
    expect(((await profile.json()) as { voiceInputOnDevice: boolean }).voiceInputOnDevice).toBe(true);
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
