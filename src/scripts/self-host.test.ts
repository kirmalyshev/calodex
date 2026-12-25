// The installer, run for real with `git`, `docker` and `curl` replaced on PATH (calodex#1182).
//
// What it writes to `.env.prod` and what it tells the person are the whole of its product, so both
// are asserted on an actual run rather than on the text of the script.

import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Run the installer; `start` is the status `/start` answers with. `keep` pre-writes `.env.prod`. */
function install(start: string, env: Record<string, string> = {}, keep?: (example: string) => string) {
  const dir = mkdtempSync(join(tmpdir(), "eait-self-host-"));
  dirs.push(dir);
  const bin = join(dir, "bin");
  const app = join(dir, "app");
  mkdirSync(bin);
  mkdirSync(join(app, ".git"), { recursive: true });
  copyFileSync(join(ROOT, ".env.prod.example"), join(app, ".env.prod.example"));
  if (keep) writeFileSync(join(app, ".env.prod"), keep(readFileSync(join(ROOT, ".env.prod.example"), "utf8")));
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("git", "exit 0");
  stub("docker", "exit 0");
  stub("curl", `case "$*" in */health*) echo '{"ok":true}' ;; */start*) printf %s ${start} ;; esac`);
  const run = Bun.spawnSync(["sh", join(ROOT, "src/scripts/self-host.sh")], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, EAIT_DIR: app, EAIT__BACKEND__LLM_API_KEY: "k", EAIT__BACKEND__TELEGRAM_BOT_TOKEN: "t", ...env },
    stdin: "ignore",
  });
  const file = readFileSync(join(app, ".env.prod"), "utf8");
  return {
    code: run.exitCode,
    out: run.stdout.toString() + run.stderr.toString(),
    mail: /^EAIT__BACKEND__MAIL_PROVIDER=(.*)$/m.exec(file)?.[1],
    https: /^EAIT__DEPLOY__HTTPS_PORT=(.*)$/m.exec(file)?.[1],
  };
}

const PUBLIC = { EAIT_DOMAIN: "eait.example.com", EAIT_ACME_EMAIL: "you@example.com" };

describe("the installer leaves a person able to sign in, or says what is missing", () => {
  it("prints codes to the log on a loopback install, and says where", () => {
    const r = install("200");
    expect(r.code).toBe(0);
    expect(r.mail).toBe("log");
    expect(r.out).toContain("up: http://localhost:8080");
    expect(r.out).toMatch(/sign in:.*code/);
    // The compose file refuses to interpolate without the env file, so a hint lacking it fails.
    expect(r.out).toMatch(/--env-file \S+\/\.env\.prod logs backend/);
  });

  it("never turns the log mailer on for a public host, and names what sign-in needs", () => {
    const r = install("404", PUBLIC);
    expect(r.code).toBe(0);
    expect(r.mail).toBe("resend");
    expect(r.out).toContain("nobody can sign in yet");
    expect(r.out).toContain("EAIT__BACKEND__RESEND_API_KEY");
    expect(r.out).toContain("EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID");
    expect(r.out).not.toContain("logs backend");
  });

  it("says nothing is missing on a public host whose /start answers", () => {
    const r = install("200", PUBLIC);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("nobody can sign in yet");
  });

  it("keeps an existing .env.prod, and fails naming the line when /start is off on loopback", () => {
    const r = install("404", {}, (example) => example
      .replace(/^EAIT__DEPLOY__DOMAIN=.*$/m, "EAIT__DEPLOY__DOMAIN=http://localhost")
      .replace(/^EAIT__BACKEND__PUBLIC_WEB_URL=.*$/m, "EAIT__BACKEND__PUBLIC_WEB_URL=http://localhost:8080"));
    expect(r.code).toBe(1);
    expect(r.mail).toBe("resend");
    expect(r.out).toContain("EAIT__BACKEND__MAIL_PROVIDER=log");
  });
});

// calodex#1197: a localhost site is plain HTTP, so holding 443 only makes the install fail where
// something else has it. Host port 0 is any free one.
describe("the port a localhost install never uses", () => {
  const local = (port: string) => (example: string) => example
    .replace(/^EAIT__DEPLOY__DOMAIN=.*$/m, "EAIT__DEPLOY__DOMAIN=http://localhost")
    .replace(/^EAIT__DEPLOY__HTTPS_PORT=.*$/m, `EAIT__DEPLOY__HTTPS_PORT=${port}`);

  it("is not 443 on a fresh localhost install", () => {
    expect(install("200").https).toBe("0");
  });

  it("is moved off 443 by a second run, so the install that failed on it recovers", () => {
    expect(install("200", {}, local("443")).https).toBe("0");
  });

  it("goes back to 443 when the install is moved to a public domain", () => {
    const moved = (example: string) => local("0")(example)
      .replace(/^EAIT__DEPLOY__DOMAIN=.*$/m, "EAIT__DEPLOY__DOMAIN=eait.example.com");
    expect(install("200", {}, moved).https).toBe("443");
  });

  it("keeps a port the operator chose, and 443 on a public host", () => {
    expect(install("200", {}, local("8443")).https).toBe("8443");
    expect(install("200", PUBLIC).https).toBe("443");
  });
});

// calodex#1196: settings that look complete and are not.
describe("the installer warns about mail settings that do not do what they seem to", () => {
  const env = (values: Record<string, string>) => (example: string) => Object.entries(values)
    .reduce((text, [k, v]) => text.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`), example);
  const DOMAIN = { EAIT__DEPLOY__DOMAIN: "eait.example.com" };
  const LOG = "prints live sign-in codes";
  const SENDER = "EAIT__BACKEND__MAIL_FROM is still";

  it("says codes are logged when a localhost install was moved to a public domain", () => {
    const r = install("200", {}, env({ ...DOMAIN, EAIT__BACKEND__MAIL_PROVIDER: "log" }));
    expect(r.code).toBe(0);
    expect(r.out).toContain(LOG);
    // Named, not changed: the operator may have chosen it.
    expect(r.mail).toBe("log");
    expect(install("200").out).not.toContain(LOG);
  });

  it("says a Resend key cannot send from the shipped sender", () => {
    const key = { ...DOMAIN, EAIT__BACKEND__RESEND_API_KEY: "re_not_real" };
    const r = install("200", {}, env(key));
    expect(r.code).toBe(0);
    expect(r.out).toContain(SENDER);
    expect(r.out).not.toContain("re_not_real");
    for (const from of ["Calodex <login@calodex.app>", "eait <login@eait.fit>"]) {
      expect(install("200", {}, env({ ...key, EAIT__BACKEND__MAIL_FROM: from })).out).toContain(SENDER);
    }
    expect(install("200", {}, env({ ...key, EAIT__BACKEND__MAIL_FROM: "me <login@example.com>" })).out).not.toContain(SENDER);
    expect(install("200", {}, env(DOMAIN)).out).not.toContain(SENDER);
  });
});

describe("a public deploy that names no mailer", () => {
  it("falls back to no email sign-in in the compose file, never to codes in the log", () => {
    const compose = readFileSync(join(ROOT, "docker-compose.prod.yml"), "utf8");
    expect(compose).toContain("${EAIT__BACKEND__MAIL_PROVIDER:-resend}");
  });
});
