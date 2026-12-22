// SIGTERM is a graceful stop (ieat-app#3108): the deploy recreates the web container, and without a
// handler bun dies on the signal with every in-flight page cut. With one, `server.stop()` lets them
// finish and the process exits 0 instead of by signal.

import { expect, test } from "bun:test";
import { join } from "node:path";

// Port zero is the operating system's own free-port allocation (#1210): the random high port this
// picked could already be taken by a parallel run. The bound port is read back off the server's
// own banner; stdout keeps draining into `out` so a failure message can show the whole log.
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

test("the web server exits 0 on SIGTERM, after stopping, not killed by the signal", async () => {
  const p = Bun.spawn(["bun", join(import.meta.dir, "index.ts")], {
    env: { ...process.env, EAIT__FRONTEND__PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(p.stderr).text();
  const out = { text: "" };
  const port = await listenPort(p, /\[eait-web\] http:\/\/\S+:(\d+)/, out);
  if (port === null) {
    try { p.kill("SIGKILL"); } catch {}
    await p.exited;
    throw new Error(`web server never printed its listener on an OS-assigned port:\n${await stderr}\n${out.text}`);
  }
  let up = false;
  for (let i = 0; i < 100 && !up && p.exitCode === null; i++) {
    up = await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false);
    if (!up) await Bun.sleep(50);
  }
  if (!up) {
    try { p.kill("SIGKILL"); } catch {}
    await p.exited;
    throw new Error(`web server never answered /health (exit ${p.exitCode}):\n${await stderr}\n${out.text}`);
  }
  p.kill("SIGTERM");
  expect(await p.exited).toBe(0);
  expect(p.signalCode).toBeNull();
}, 20_000);
