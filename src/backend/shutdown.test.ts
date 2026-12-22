// SIGTERM's order (ieat-app#3108): out of the proxy's rotation FIRST, and only once the proxy has
// had time to notice, stop accepting. Closing the listener in the same tick `/health` goes 503
// leaves Caddy sending requests here for up to two health intervals, and a POST on a pooled
// connection to a closed listener is a 502 Caddy will not retry.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { leaveRotation } from "./shutdown.ts";

// Port zero is the operating system's own free-port allocation (#1210): the random high port this
// picked could already be taken by a parallel run, the fix index.switch.test.ts already carries.
// The bound port is read back off the server's own banner; stdout keeps draining into `out` so a
// failure message can show the whole log.
function listenPort(p: ReturnType<typeof Bun.spawn>, banner: RegExp, out: { text: string }): Promise<number | null> {
  if (p.stdout === undefined || typeof p.stdout === "number") return Promise.resolve(null);
  const reader = p.stdout.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + 15_000;
  return new Promise((resolve) => {
    void (async () => {
      while (Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          Bun.sleep(deadline - Date.now()).then(() => "timeout" as const),
        ]);
        if (chunk === "timeout" || chunk.done) return resolve(null);
        out.text += decoder.decode(chunk.value, { stream: true });
        const match = out.text.match(banner);
        if (match) {
          resolve(Number(match[1]));
          for (;;) {
            const rest = await reader.read();
            if (rest.done) return;
            out.text += decoder.decode(rest.value, { stream: true });
          }
        }
      }
      resolve(null);
    })().catch(() => resolve(null));
  });
}

test("unhealthy first, then the settle wait, then the listener stops", async () => {
  const order: string[] = [];
  await leaveRotation({
    markDraining: () => order.push("draining"),
    settleMs: 5000,
    sleep: async (ms) => void order.push(`sleep ${ms}`),
    stop: async () => void order.push("stop"),
  });
  expect(order).toEqual(["draining", "sleep 5000", "stop"]);
});

test("the real server, on SIGTERM: /health 503 while other routes still answer, then it exits", async () => {
  const p = Bun.spawn(["bun", join(import.meta.dir, "index.ts"), "--demo"], {
    env: { ...process.env, EAIT__BACKEND__PORT: "0", EAIT__BACKEND__SHUTDOWN_SETTLE_MS: "1500" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(p.stderr).text();
  const out = { text: "" };
  const port = await listenPort(p, /\[eait\] listening on http:\/\/\S+:(\d+)/, out);
  if (port === null) {
    try { p.kill("SIGKILL"); } catch {}
    await p.exited;
    throw new Error(`demo server never printed its listener on an OS-assigned port:\n${await stderr}\n${out.text}`);
  }
  const base = `http://127.0.0.1:${port}`;
  const status = (path: string) => fetch(base + path).then((r) => r.status, () => 0);
  let health = 0;
  for (let i = 0; i < 600 && health !== 200 && p.exitCode === null; i++) {
    health = await status("/health");
    if (health !== 200) await Bun.sleep(50);
  }
  if (health !== 200) {
    try { p.kill("SIGKILL"); } catch {}
    await p.exited;
    throw new Error(`demo server never answered health 200 (last ${health}, exit ${p.exitCode}):\n${await stderr}\n${out.text}`);
  }
  p.kill("SIGTERM");
  await Bun.sleep(300);
  expect(await status("/health")).toBe(503);
  expect(await status("/v1/profile")).toBe(401); // the listener is still open: the backend answered
  expect(await p.exited).toBe(0);
}, 45_000);
