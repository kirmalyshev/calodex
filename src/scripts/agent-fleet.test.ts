// `./dev retire` drops databases and removes directories, so its refusals are proven on a real
// repository in a temp directory — "would it remove a tree it should keep" is a question about
// git, not about a function's arguments. The fixture carries this repo's real `dev` dispatch and
// retire implementation, while `db.sh`, `bun`, `docker` and `gh` are stand-ins: the suite needs no
// Docker, no database and no network, and a direct call around `db.sh` is seen.

import { test, expect, describe, beforeAll, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync, mkdirSync, cpSync, readFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { build, planAction, sh } from "./dev-ls.ts";
import { parseWorktrees } from "./dev-env.ts";

const HAS_PROC_TOOLS = Boolean(Bun.which("lsof")) && Boolean(Bun.which("ps")) && Boolean(Bun.which("bash")) && Boolean(Bun.which("nohup"));
const HAS_PTY = Boolean(Bun.which("python3"));


describe("./dev retire on a real repository", () => {
  let dir = "", main = "", log = "", forbidden = "", ghlog = "", stubbin = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.toString().trim();
  };
  const retire = (args: string[], opts: { cwd?: string } = {}) => {
    const r = Bun.spawnSync({ cmd: ["./dev", "retire", ...args], cwd: opts.cwd ?? main, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, PATH: `${stubbin}:${process.env.PATH}` } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const wt = (name: string) => join(dir, name);
  const addWt = (name: string) => {
    git(main, "worktree", "add", "-q", "-b", name, wt(name));
    return wt(name);
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const forbiddenCalls = () => (existsSync(forbidden) ? readFileSync(forbidden, "utf8") : "");
  const ghCalls = () => (existsSync(ghlog) ? readFileSync(ghlog, "utf8") : "");
  const derive = (w: string, name: string) => {
    writeFileSync(join(w, ".env.worktree"), `EAIT_DB_NAME=eait_${name}\nEAIT_TEST_DB_NAME=eait_${name}__test\n`);
  };
  const lines = () => calls().trim().split("\n").filter((l) => l !== "");

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-retire-")));
    main = join(dir, "main");
    log = join(dir, "calls.log");
    forbidden = join(dir, "forbidden.log");
    ghlog = join(dir, "gh.log");
    stubbin = join(dir, "stubbin");
    // A LOCAL bare repository whose path is GitHub-shaped: `git remote get-url` therefore gives
    // `slugOf` a real owner/name answer while every fetch and push stays on this machine.
    const bare = join(dir, "github.com", "kirmalyshev", "calodex.git");
    mkdirSync(dirname(bare), { recursive: true });
    git(dir, "init", "-q", "--bare", "-b", "main", bare);
    git(dir, "clone", "-q", bare, "main");
    writeFileSync(join(main, ".gitignore"), ".env\n.env.worktree\n.eait-slot\n.dev/\nnode_modules/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });

    // The real dispatch and the real implementation under test. `dev` itself gains one logging
    // line so the suite can prove order; it still delegates to the real `dev.sh` unchanged.
    for (const f of ["dev.sh", "dev-retire.ts", "dev-ls.ts", "dev-env.ts", "dev-procs.ts", "dev-work.ts", "worktree.sh"]) {
      cpSync(join(import.meta.dir, f), join(main, "src", "scripts", f));
    }
    writeFileSync(join(main, "dev"), `#!/bin/sh
echo "$(pwd -P): dev $@" >> "${log}"
if [ "$1" = "down" ] && [ -f "${dir}/dev-fail" ]; then exit 1; fi
exec sh "$(dirname "$0")/src/scripts/dev.sh" "$@"
`);
    chmodSync(join(main, "dev"), 0o755);

    // The target worktree's `db.sh`, reduced to a recording stand-in: the retire must call it,
    // and must never know what it calls beneath.
    writeFileSync(join(main, "src", "scripts", "db.sh"), `#!/bin/sh
echo "$(pwd -P): db.sh $@" >> "${log}"
[ -f "${dir}/db-fail" ] && exit 1
exit 0
`);
    chmodSync(join(main, "src", "scripts", "db.sh"), 0o755);

    mkdirSync(stubbin, { recursive: true });
    // `bun` is a pass-through for the one command under test and a recording stand-in for the
    // target's `dev-env.ts clean`; any other use is a successful no-op rather than the host's bun.
    const realBun = process.execPath.replaceAll("'", "'\\''");
    writeFileSync(join(stubbin, "bun"), `#!/bin/sh
echo "$(pwd -P): bun $@" >> "${log}"
if [ "$1" = "src/scripts/dev-retire.ts" ]; then exec '${realBun}' "$@"; fi
if [ "$1" = "src/scripts/dev-env.ts" ] && [ "$2" = "clean" ]; then
  [ -f "${dir}/clean-fail" ] && exit 1
  exit 0
fi
exit 0
`);
    chmodSync(join(stubbin, "bun"), 0o755);
    // Docker is beneath db.sh and must never be asked. `gh` is the opposite: the merged-PR proof
    // must ask it, so this stand-in records the call, can be made to fail, and applies the real
    // `--jq` selection to a fixture response instead of answering from the URL alone.
    writeFileSync(join(stubbin, "docker"), `#!/bin/sh
echo "docker $@" >> "${forbidden}"
exit 1
`);
    chmodSync(join(stubbin, "docker"), 0o755);
    writeFileSync(join(dir, "gh-stub.js"), `import { existsSync, readFileSync } from "node:fs";
const fixtureDir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
const endpoint = args[args.indexOf("api") + 1] ?? "";
const sha = /\\/commits\\/([0-9a-f]{40})\\/pulls/.exec(endpoint)?.[1];
if (!sha || endpoint !== "repos/kirmalyshev/calodex/commits/" + sha + "/pulls") process.exit(2);
const jq = args.indexOf("--jq");
if (jq < 0 || !args[jq + 1]) process.exit(2);
const filter = args[jq + 1];
if (!filter.includes("map(select(") || !filter.includes("| length")) process.exit(2);
// Every commit query carries an UNMERGED exact-head PR. A correct merged_at select drops it; if
// that half of the filter is lost, the refusals below turn into accepts and the tests fail.
const rows = [{ merged_at: null, head: { sha } }];
const mergedFile = fixtureDir + "/merged.sha";
if (existsSync(mergedFile)) rows.push({ merged_at: "2026-01-01T00:00:00Z", head: { sha: readFileSync(mergedFile, "utf8").trim() } });
let selected = rows;
if (filter.includes(".merged_at != null")) selected = selected.filter((pr) => pr.merged_at !== null);
const wanted = /\\.head\\.sha == "([0-9a-f]{40})"/.exec(filter);
if (wanted) selected = selected.filter((pr) => pr.head.sha === wanted[1]);
console.log(selected.length);
`);
    writeFileSync(join(stubbin, "gh"), `#!/bin/sh
echo "gh $@" >> "${ghlog}"
[ -f "${dir}/gh-fail" ] && exit 1
out=$('${realBun}' '${join(dir, "gh-stub.js").replaceAll("'", "'\\''")}' "$@" 2>&1)
code=$?
echo "gh-stub status $code out $out" >> "${ghlog}"
printf '%s\n' "$out"
exit $code
`);
    chmodSync(join(stubbin, "gh"), 0o755);

    writeFileSync(join(main, "a"), "a\n");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => {
    for (const f of [log, forbidden, ghlog, join(dir, "dev-fail"), join(dir, "db-fail"), join(dir, "clean-fail"), join(dir, "merged.sha"), join(dir, "gh-fail")]) {
      if (existsSync(f)) rmSync(f);
    }
  });

  test("a derived worktree retires through its own down, drop, clean and git remove, in order", () => {
    const w = addWt("t1");
    mkdirSync(join(w, ".dev"));
    derive(w, "t1");
    const r = retire([w]);
    expect(r.code).toBe(0);
    // `down` itself may ask dev-env for the derived keys; what retire owns is the irreversible
    // sequence, so the assertion is on those three steps rather than every line the stack writes.
    expect(lines().filter((l) => l.endsWith("dev down") || l.includes("db.sh drop") || l.endsWith("dev-env.ts clean"))).toEqual([
      `${w}: dev down`,
      `${w}: db.sh drop --yes`,
      `${w}: bun src/scripts/dev-env.ts clean`,
    ]);
    expect(r.out).toContain("✓ t1: drop the databases eait_t1 and eait_t1__test");
    expect(r.out).toContain("✓ t1: remove the worktree");
    expect(existsSync(w)).toBe(false);
    expect(forbiddenCalls()).toBe("");
  });

  test("a cut-short .env.worktree drops nothing — and never slot 0's databases", () => {
    const w = addWt("short");
    writeFileSync(join(w, ".env.worktree"), "EAIT_SLOT=4\n");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("names no database");
    expect(calls()).not.toContain("db.sh drop");
    expect(calls()).toContain("dev-env.ts clean");
    expect(existsSync(w)).toBe(false);
  });

  test("a .env.worktree naming slot 0's databases is refused before even the stack is stopped", () => {
    const w = addWt("slot0");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait\nEAIT_TEST_DB_NAME=eait__test\n");
    mkdirSync(join(w, ".dev"));
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("slot 0");
    expect(calls()).not.toContain(`${w}: dev down`);
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
  });

  test("a test database not derived from the dev one is refused", () => {
    const w = addWt("wrongtest");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_wrongtest\nEAIT_TEST_DB_NAME=eait_other__test\n");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not 'eait_wrongtest__test'");
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
  });

  test("an unregistered directory is refused even when it carries this repo's marks", () => {
    const stranger = join(dir, "stranger");
    mkdirSync(join(stranger, "src", "scripts"), { recursive: true });
    writeFileSync(join(stranger, ".env.worktree"), "EAIT_DB_NAME=eait_stranger\n");
    writeFileSync(join(stranger, "src", "scripts", "db.sh"), "#!/bin/sh\n");
    const r = retire([stranger]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not a registered worktree");
    expect(calls()).not.toContain("db.sh drop");
  });

  test("the main checkout is refused", () => {
    const r = retire([main]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("main worktree");
  });

  test("running from inside the target is refused", () => {
    const w = addWt("inside");
    const r = retire([w], { cwd: w });
    expect(r.code).toBe(1);
    expect(r.out).toContain("standing in it");
    expect(existsSync(w)).toBe(true);
  });

  test("a directory whose .git is gone is refused — git cannot remove it", () => {
    const w = addWt("husk");
    rmSync(join(w, ".git"));
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(".git");
    rmSync(w, { recursive: true, force: true });
    git(main, "worktree", "prune");
  });

  test("a stale registration whose directory is gone is cleared", () => {
    const w = addWt("gone");
    rmSync(w, { recursive: true, force: true });
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("clear the stale worktree entry");
  });

  test("a locked worktree is refused with the lock's reason, before anything irreversible", () => {
    const w = addWt("locked");
    mkdirSync(join(w, ".dev"));
    derive(w, "locked");
    git(main, "worktree", "lock", "--reason", "an agent is working here", w);
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("locked");
    expect(r.out).toContain("an agent is working here");
    expect(calls()).not.toContain(`${w}: dev down`);
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
    git(main, "worktree", "unlock", w);
  });

  test("--decide=delete takes a tree with uncommitted changes", () => {
    const w = addWt("decide");
    writeFileSync(join(w, "new"), "x\n");
    const r = retire([w, "--decide=delete"]);
    expect(r.code).toBe(0);
    expect(existsSync(w)).toBe(false);
  });

  test("a foreign process rooted in the tree is refused before even the stack is stopped", async () => {
    const w = addWt("occupied");
    mkdirSync(join(w, ".dev"));
    derive(w, "occupied");
    const proc = Bun.spawn(["sleep", "30"], { cwd: w, stdout: "ignore", stderr: "ignore" });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const r = retire([w]);
      expect(r.code).toBe(1);
      expect(r.out).toContain("live process:");
      expect(r.out).toContain("sleep");
      expect(calls()).not.toContain(`${w}: dev down`);
      expect(calls()).not.toContain("db.sh drop");
      expect(existsSync(w)).toBe(true);
    } finally {
      proc.kill();
      await proc.exited;
    }
  });

  (HAS_PROC_TOOLS ? test : test.skip)("a pidfile-verified own service does not block retire", async () => {
    const w = addWt("svc");
    mkdirSync(join(w, ".dev"));
    derive(w, "svc");
    // What a backend pidfile names: `bun src/backend/index.ts`. `nohup … &` detaches it from the
    // test process, so `./dev down` can kill and reap it here rather than waiting on a zombie.
    const started = Bun.spawnSync({
      cmd: ["sh", "-c", "nohup bash -c 'exec -a \"bun src/backend/index.ts\" sleep 60' >/dev/null 2>&1 & echo $! > .dev/backend.pid"],
      cwd: w,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(started.success).toBe(true);
    const pid = Number(readFileSync(join(w, ".dev", "backend.pid"), "utf8").trim());
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const r = retire([w]);
      expect(r.code).toBe(0);
      expect(calls()).toContain(`${w}: dev down`);
      expect(calls()).toContain(`${w}: db.sh drop --yes`);
      expect(existsSync(w)).toBe(false);
    } finally {
      try { process.kill(pid, "SIGTERM"); } catch {}
    }
  });

  test("unpushed unmerged commits are refused before anything irreversible", () => {
    const w = addWt("unpushed-no");
    writeFileSync(join(w, "b"), "b\n");
    git(w, "add", "b");
    git(w, "commit", "-qm", "b");
    derive(w, "unpushed_no");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("1 unpushed commit(s)");
    expect(calls()).not.toContain(`${w}: dev down`);
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
    expect(forbiddenCalls()).toBe("");
  });

  test("unpushed commits whose patch is proven in origin/main retire", () => {
    const w = addWt("merged-patch");
    writeFileSync(join(w, "merged-patch"), "b\n");
    git(w, "add", "merged-patch");
    git(w, "commit", "-qm", "merged patch");
    const head = git(w, "rev-parse", "HEAD");
    // A cherry-pick is the squash-merge shape: the patch is upstream, the commit itself is not.
    git(main, "cherry-pick", "-x", head);
    git(main, "push", "-q", "origin", "main");
    derive(w, "merged_patch");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("every commit is in origin/main");
    expect(existsSync(w)).toBe(false);
    expect(forbiddenCalls()).toBe("");
  });

  test("a two-commit squash merge retires through the merged-PR proof", () => {
    const w = addWt("squash-pr");
    // TWO commits, so neither patch-id can equal the combined squash commit on main: `git cherry`
    // must fail here, leaving the exact-HEAD merged-PR proof as the only safe acceptance.
    writeFileSync(join(w, "sq-a"), "sq-a\n");
    git(w, "add", "sq-a");
    git(w, "commit", "-qm", "sq a");
    writeFileSync(join(w, "sq-b"), "sq-b\n");
    git(w, "add", "sq-b");
    git(w, "commit", "-qm", "sq b");
    git(w, "push", "-q", "origin", "squash-pr");
    writeFileSync(join(main, "sq-a"), "sq-a\n");
    writeFileSync(join(main, "sq-b"), "sq-b\n");
    git(main, "add", "sq-a", "sq-b");
    git(main, "commit", "-qm", "squashed sq a+b");
    git(main, "push", "-q", "origin", "main");
    git(main, "push", "-q", "origin", "--delete", "squash-pr");
    git(w, "fetch", "-q", "origin", "--prune");
    const head = git(w, "rev-parse", "HEAD");
    writeFileSync(join(dir, "merged.sha"), head);
    derive(w, "squash_pr");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("a merged PR names this HEAD");
    expect(ghCalls()).toContain(`repos/kirmalyshev/calodex/commits/${head}/pulls`);
    expect(calls()).toContain(`${w}: db.sh drop --yes`);
    expect(existsSync(w)).toBe(false);
    expect(forbiddenCalls()).toBe("");
  });

  test("when gh cannot answer, unpushed work is refused", () => {
    const w = addWt("nogh");
    writeFileSync(join(w, "nogh"), "c\n");
    git(w, "add", "nogh");
    git(w, "commit", "-qm", "nogh");
    derive(w, "nogh");
    writeFileSync(join(dir, "gh-fail"), "");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("1 unpushed commit(s)");
    expect(ghCalls()).toContain("gh api repos/kirmalyshev/calodex/commits/");
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
    expect(forbiddenCalls()).toBe("");
  });

  test("a merged PR naming another head sha does not prove this HEAD", () => {
    const w = addWt("wrong-head");
    writeFileSync(join(w, "wrong-head"), "c\n");
    git(w, "add", "wrong-head");
    git(w, "commit", "-qm", "wrong head");
    derive(w, "wrong_head");
    writeFileSync(join(dir, "merged.sha"), git(main, "rev-parse", "HEAD"));
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("1 unpushed commit(s)");
    expect(ghCalls()).toContain("gh api repos/kirmalyshev/calodex/commits/");
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
    expect(forbiddenCalls()).toBe("");
  });

  test("when down fails, the database is not dropped and the tree stays", () => {
    const w = addWt("downfails");
    mkdirSync(join(w, ".dev"));
    derive(w, "downfails");
    writeFileSync(join(dir, "dev-fail"), "");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ downfails: stop the stack");
    expect(calls()).toContain(`${w}: dev down`);
    expect(calls()).not.toContain("db.sh drop");
    expect(existsSync(w)).toBe(true);
  });

  test("when the drop fails, clean and remove do not run", () => {
    const w = addWt("db-fails");
    mkdirSync(join(w, ".dev"));
    derive(w, "db_fails");
    writeFileSync(join(dir, "db-fail"), "");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ db-fails: drop the databases");
    expect(calls()).toContain(`${w}: db.sh drop --yes`);
    expect(calls()).not.toContain("dev-env.ts clean");
    expect(existsSync(w)).toBe(true);
  });

  test("when clean fails, the worktree is not removed", () => {
    const w = addWt("cleanfails");
    mkdirSync(join(w, ".dev"));
    derive(w, "cleanfails");
    writeFileSync(join(dir, "clean-fail"), "");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ cleanfails: remove its env files");
    expect(calls()).toContain(`${w}: db.sh drop --yes`);
    expect(existsSync(w)).toBe(true);
  });
});

// `ready.sh` runs the worktree's own commands; the fixture's stubs record them, so the suite sees
// ORDER (.env before setup) and FALLBACK (a failed `db.sh up` still exits 0, seed skipped).
describe(".agent-fleet/ready.sh on a real repository", () => {
  let dir = "", main = "", log = "", stubbin = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const ready = (w: string) => {
    const r = Bun.spawnSync({ cmd: ["sh", join(main, ".agent-fleet", "ready.sh"), w], cwd: main, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, PATH: `${stubbin}:${process.env.PATH}` } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-ready-")));
    main = join(dir, "main");
    log = join(dir, "calls.log");
    stubbin = join(dir, "stubbin");
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    writeFileSync(join(main, ".gitignore"), ".env\n.env.worktree\n.eait-slot\n.dev/\nnode_modules/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    writeFileSync(join(main, "src", "scripts", "db.sh"),
      `#!/bin/sh\necho "db.sh $@" >> "${log}"\n[ -f "${dir}/db-fail" ] && exit 1\nexit 0\n`);
    chmodSync(join(main, "src", "scripts", "db.sh"), 0o755);
    cpSync(join(import.meta.dir, "dev.sh"), join(main, "src", "scripts", "dev.sh"));
    writeFileSync(join(main, "dev"), `#!/bin/sh
echo "dev $@" >> "${log}"
if [ "$1" = "ready" ]; then exec sh src/scripts/dev.sh "$@"; fi
exit 0
`);
    chmodSync(join(main, "dev"), 0o755);
    mkdirSync(stubbin, { recursive: true });
    writeFileSync(join(stubbin, "bun"), `#!/bin/sh
echo "bun $*" >> "${log}"
if [ "$1" = "src/scripts/dev-env.ts" ] && [ "$2" = "setup" ]; then
  if [ -f .env ]; then echo "setup:saw-env" >> "${log}"; else echo "setup:no-env" >> "${log}"; fi
fi
exit 0
`);
    chmodSync(join(stubbin, "bun"), 0o755);
    mkdirSync(join(main, ".agent-fleet"), { recursive: true });
    cpSync(join(import.meta.dir, "..", "..", ".agent-fleet", "ready.sh"), join(main, ".agent-fleet", "ready.sh"));
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => {
    if (existsSync(log)) rmSync(log);
    if (existsSync(join(dir, "db-fail"))) rmSync(join(dir, "db-fail"));
  });

  test("copies .env from main BEFORE dev-env.ts setup, installs, makes databases, seeds", () => {
    // `.env` holds the keys the checkout cannot; only a copied file makes `setup` see one.
    writeFileSync(join(main, ".env"), "EAIT__BACKEND__KEY=from-main\n");
    const w = join(dir, "w1");
    git(main, "worktree", "add", "-q", "-b", "w1", w);
    const r = ready(w);
    expect(r.code).toBe(0);
    expect(readFileSync(join(w, ".env"), "utf8")).toBe("EAIT__BACKEND__KEY=from-main\n");
    expect(calls()).toContain("bun install");
    expect(calls()).toContain("setup:saw-env");
    expect(calls()).toContain("db.sh up");
    expect(calls()).toContain("dev seed");
  });

  test("an .env already in the worktree is kept", () => {
    const w = join(dir, "w2");
    git(main, "worktree", "add", "-q", "-b", "w2", w);
    writeFileSync(join(w, ".env"), "EAIT__BACKEND__KEY=mine\n");
    const r = ready(w);
    expect(r.code).toBe(0);
    expect(readFileSync(join(w, ".env"), "utf8")).toBe("EAIT__BACKEND__KEY=mine\n");
    expect(calls()).toContain("setup:saw-env");
  });

  test("a failed `db.sh up` is a warning, not a failed spawn — and seed is skipped", () => {
    writeFileSync(join(dir, "db-fail"), "");
    const w = join(dir, "w3");
    git(main, "worktree", "add", "-q", "-b", "w3", w);
    const r = ready(w);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Postgres did not come up");
    expect(calls()).not.toContain("dev seed");
  });
});

// `seed` and `prompts` write into whatever database the environment names — and bun ranks the
// CALLER's environment above `.env`, so a shell carrying another worktree's `EAIT__BACKEND__*`
// aims them there. The command must clear the derived keys first. Real `dev.sh`, real
// `dev-env.ts` and real `worktree.sh`; `bun` is a stand-in that answers `dev-env.ts` for real and
// records the environment the seeder would have seen.
describe("./dev seed and ./dev prompts cannot inherit another worktree's settings", () => {
  let dir = "", main = "", log = "", stubbin = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const dev = (args: string[], cwd: string, env: Record<string, string>) => {
    const r = Bun.spawnSync({ cmd: ["./dev", ...args], cwd, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, ...env, PATH: `${stubbin}:${process.env.PATH}` } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-envleak-")));
    main = join(dir, "main");
    log = join(dir, "calls.log");
    stubbin = join(dir, "stubbin");
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    writeFileSync(join(main, ".gitignore"), ".env\n.env.worktree\n.eait-slot\n.dev/\nnode_modules/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    for (const f of ["dev.sh", "dev-env.ts", "worktree.sh"]) {
      cpSync(join(import.meta.dir, f), join(main, "src", "scripts", f));
    }
    writeFileSync(join(main, "dev"), `#!/bin/sh
exec sh "$(dirname "$0")/src/scripts/dev.sh" "$@"
`);
    chmodSync(join(main, "dev"), 0o755);
    mkdirSync(stubbin, { recursive: true });
    // `dev-env.ts` runs for real — `setup` derives the worktree and `derived-keys` names the list
    // `load_env` clears. Anything writing rows records what it inherited instead of writing.
    const realBun = process.execPath.replaceAll("'", "'\\''");
    writeFileSync(join(stubbin, "bun"), `#!/bin/sh
echo "bun $*" >> "${log}"
case "$1" in
  src/scripts/dev-env.ts) exec '${realBun}' "$@" ;;
  src/scripts/seed.ts | src/scripts/prompts.ts)
    echo "$1: EAIT__BACKEND__DATABASE_URL=[\${EAIT__BACKEND__DATABASE_URL-UNSET}] EAIT_DB_NAME=[\${EAIT_DB_NAME-UNSET}]" >> "${log}"
    ;;
esac
exit 0
`);
    chmodSync(join(stubbin, "bun"), 0o755);
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => { if (existsSync(log)) rmSync(log); });

  // `w-env`'s own `.env.worktree` derives `eait_w_env`; the calling shell carries ANOTHER
  // worktree's `EAIT__BACKEND__DATABASE_URL` and `EAIT_DB_NAME`. The seeder must see neither.
  const inherited = {
    EAIT__BACKEND__DATABASE_URL: "postgres://eait_app:eait@127.0.0.1:5433/eait_other",
    EAIT_DB_NAME: "eait_other",
  };

  test("a shell carrying another worktree's keys still seeds THIS worktree's database", () => {
    const w = join(dir, "w-env-seed");
    git(main, "worktree", "add", "-q", "-b", "w-env-seed", w);
    const r = dev(["seed"], w, inherited);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("eait_other");
    expect(calls()).toContain("src/scripts/seed.ts: EAIT__BACKEND__DATABASE_URL=[UNSET] EAIT_DB_NAME=[eait_w_env_seed]");
  });

  test("./dev prompts clears the same inherited keys", () => {
    const w = join(dir, "w-env-prompts");
    git(main, "worktree", "add", "-q", "-b", "w-env-prompts", w);
    const r = dev(["prompts", "list"], w, inherited);
    expect(r.code).toBe(0);
    expect(calls()).toContain("src/scripts/prompts.ts: EAIT__BACKEND__DATABASE_URL=[UNSET] EAIT_DB_NAME=[eait_w_env_prompts]");
  });
});

// A pidfile names a process; the scan asks lsof for every process's cwd rather than handing it a
// list — `lsof -p` exits 1 when ANY pid in the list is dead, and `build` then read nothing, so one
// stale pidfile in any checkout made every live stack read "stale" and `retire`/`clean` misjudge.
describe("dev-ls build beside a dead pidfile", () => {
  let dir = "";
  const entries = (...names: string[]) => names.map((n, i) => ({ path: join(dir, n), branch: n }));

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-ls-scan-")));
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  (HAS_PROC_TOOLS ? test : test.skip)("one dead pid in the list leaves a live stack recognised", async () => {
    const dead = join(dir, "dead"), live = join(dir, "live");
    for (const w of [dead, live]) mkdirSync(join(w, ".dev"), { recursive: true });
    // A pidfile naming a pid that already exited.
    const gone = Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" });
    await gone.exited;
    writeFileSync(join(dead, ".dev", "backend.pid"), `${gone.pid}\n`);
    // A live "backend" out of `live`: pidfile names the launching shell, whose command carries the
    // needle — the same shape ./dev up writes.
    const started = Bun.spawnSync({
      cmd: ["sh", "-c", "nohup bash -c 'exec -a \"bun src/backend/index.ts\" sleep 60' >/dev/null 2>&1 & echo $! > .dev/backend.pid"],
      cwd: live, stdout: "pipe", stderr: "pipe",
    });
    expect(started.success).toBe(true);
    const pid = Number(readFileSync(join(live, ".dev", "backend.pid"), "utf8").trim());
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const rows = build(entries("dead", "live"));
      expect(rows[1]!.states.backend).toBe("starting");
      expect(rows[0]!.states.backend).toBe("stale");
    } finally {
      try { process.kill(pid, "SIGTERM"); } catch {}
    }
  });
});

// `left.sh` only prints — the asserts are on WHICH lines, never on a deletion.
describe(".agent-fleet/left.sh on a real repository", () => {
  let dir = "", main = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const left = () => {
    const r = Bun.spawnSync({ cmd: ["sh", join(main, ".agent-fleet", "left.sh")], cwd: main, stdout: "pipe", stderr: "pipe" });
    return r.stdout.toString();
  };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-left-")));
    main = join(dir, "main");
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    writeFileSync(join(main, "a"), "a\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    cpSync(join(import.meta.dir, "dev.sh"), join(main, "src", "scripts", "dev.sh"));
    writeFileSync(join(main, "dev"), `#!/bin/sh
if [ "$1" = "left" ]; then exec sh src/scripts/dev.sh "$@"; fi
exit 0
`);
    chmodSync(join(main, "dev"), 0o755);
    git(main, "add", "a");
    git(main, "commit", "-qm", "init");
    mkdirSync(join(main, ".agent-fleet"), { recursive: true });
    cpSync(join(import.meta.dir, "..", "..", ".agent-fleet", "left.sh"), join(main, ".agent-fleet", "left.sh"));
    git(main, "worktree", "add", "-q", "-b", "w1", join(dir, "w1"));
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  test("prints nothing when nothing is left", () => {
    expect(left()).toBe("");
  });

  test("a stale registration, a husk and a marked orphan are listed; an unmarked one is not", () => {
    const stale = join(dir, "gone");
    git(main, "worktree", "add", "-q", "-b", "gone", stale);
    rmSync(stale, { recursive: true, force: true });
    const husk = join(dir, "husk");
    git(main, "worktree", "add", "-q", "-b", "husk", husk);
    rmSync(join(husk, ".git"));
    // The mark this repository alone writes, on a path WITH A SPACE — the printing must not cut it.
    const orphan = join(dir, "fleet orphan");
    mkdirSync(orphan);
    writeFileSync(join(orphan, ".eait-slot"), "7\n");
    // An unmarked neighbour and a `.env.worktree`-only one: neither is this repository's mark.
    mkdirSync(join(dir, "other project"));
    mkdirSync(join(dir, "env-only"));
    writeFileSync(join(dir, "env-only", ".env.worktree"), "X=1\n");

    const out = left();
    expect(out).toContain(`- ${stale}`);
    expect(out).toContain(`- ${husk} (no .git — a husk)`);
    expect(out).toContain(orphan);
    expect(out).not.toContain("other project");
    expect(out).not.toContain("env-only");
    rmSync(husk, { recursive: true, force: true });
    git(main, "worktree", "prune");
  });
});

// An open `./dev ls` builds its table once at startup; a `git worktree lock` taken afterwards —
// either before pressing `x` or while the confirmation modal is open — must stop the retire before
// any step runs, rather than dropping databases and env files off the stale snapshot.
describe("interactive ./dev ls sees a lock taken after the table was read", () => {
  let dir = "", main = "", log = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const ptyDriver = `
import fcntl, os, pty, select, struct, subprocess, sys, termios, time

cwd, stage, target, reason = sys.argv[1:5]
cmd = sys.argv[5:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
env = dict(os.environ, NO_COLOR="1", TERM="xterm")
proc = subprocess.Popen(cmd, cwd=cwd, stdin=slave, stdout=slave, stderr=slave, env=env, start_new_session=True)
os.close(slave)

buf = b""
def wait_frames(n, timeout=10.0):
    global buf
    end = time.monotonic() + timeout
    while buf.count(b"\\x1b[J") < n:
        rem = end - time.monotonic()
        if rem <= 0:
            break
        r, _, _ = select.select([master], [], [], min(rem, 0.2))
        if r:
            try:
                chunk = os.read(master, 65536)
                if not chunk:
                    break
                buf += chunk
            except OSError:
                break
        elif proc.poll() is not None:
            break

wait_frames(1)
os.write(master, b"j")
wait_frames(2)
if stage == "before_x":
    subprocess.run(["git", "-C", cwd, "worktree", "lock", "--reason", reason, target], check=True)
    os.write(master, b"x")
    wait_frames(3)
    last_frame = buf.split(b"\\x1b[J")[-2] if buf.count(b"\\x1b[J") >= 3 else buf
    if b"confirm" in last_frame:
        os.write(master, b"y")
        wait_frames(4)
elif stage == "during_modal":
    os.write(master, b"x")
    wait_frames(3)
    subprocess.run(["git", "-C", cwd, "worktree", "lock", "--reason", reason, target], check=True)
    os.write(master, b"y")
    wait_frames(4)
os.write(master, b"q")
end = time.monotonic() + 5.0
while proc.poll() is None and time.monotonic() < end:
    r, _, _ = select.select([master], [], [], 0.1)
    if r:
        try:
            chunk = os.read(master, 65536)
            if not chunk:
                break
            buf += chunk
        except OSError:
            break
if proc.poll() is None:
    proc.kill()
proc.wait()
os.close(master)
sys.stdout.write(buf.decode("utf-8", errors="replace"))
sys.exit(proc.returncode)
`;

  const runInteractive = (stage: "before_x" | "during_modal", target: string, reason: string) => {
    const r = Bun.spawnSync({
      cmd: ["python3", "-c", ptyDriver, main, stage, target, reason, process.execPath, join(import.meta.dir, "dev-ls.ts")],
      stdout: "pipe", stderr: "pipe",
    });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-ls-lock-")));
    main = join(dir, "main");
    log = join(dir, "calls.log");
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    writeFileSync(join(main, ".gitignore"), ".env.worktree\n.eait-slot\n.dev/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    writeFileSync(join(main, "dev"), `#!/bin/sh
echo "$(pwd -P): dev $@" >> "${log}"
exit 0
`);
    chmodSync(join(main, "dev"), 0o755);
    writeFileSync(join(main, "src", "scripts", "db.sh"), `#!/bin/sh
echo "$(pwd -P): db.sh $@" >> "${log}"
exit 0
`);
    chmodSync(join(main, "src", "scripts", "db.sh"), 0o755);
    writeFileSync(join(main, "src", "scripts", "dev-env.ts"), `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, process.cwd() + ": dev-env.ts " + process.argv.slice(2).join(" ") + "\\n");
`);
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => { if (existsSync(log)) rmSync(log); });

  const makeWt = (name: string) => {
    const w = join(dir, name);
    const db = name.replaceAll("-", "_");
    git(main, "worktree", "add", "-q", "-b", name, w);
    mkdirSync(join(w, ".dev"));
    writeFileSync(join(w, ".env.worktree"), `EAIT_DB_NAME=eait_${db}\nEAIT_TEST_DB_NAME=eait_${db}__test\n`);
    return w;
  };

  test("planAction re-reads git for retire, stop and clean instead of trusting stale rows", () => {
    const bare = makeWt("bare-lock");
    const gone = makeWt("removed-wt");
    const moved = makeWt("moved-wt");
    try {
      const stale = build(parseWorktrees(sh(["git", "-C", main, "worktree", "list", "--porcelain"]) ?? ""));
      const bareRow = stale.find((r) => r.path === bare)!;
      const goneRow = stale.find((r) => r.path === gone)!;
      const movedRow = stale.find((r) => r.path === moved)!;

      // Mutate all three AFTER the snapshot was read.
      git(main, "worktree", "lock", bare);
      git(main, "worktree", "remove", "--force", gone);
      git(moved, "checkout", "-q", "-b", "moved-now");

      const retired = planAction("retire", [bareRow, goneRow], main, main);
      expect(retired.plans).toEqual([]);
      expect(retired.refused).toEqual([
        "bare-lock: it is locked",
        "removed-wt: it is no longer a registered worktree",
      ]);

      const stopped = planAction("stop", [goneRow, movedRow], main, main);
      expect(stopped.refused).toEqual([]);
      expect(stopped.plans.map(([r]) => r.branch)).toEqual(["moved-now"]);

      const cleaned = planAction("clean", [goneRow, movedRow], main, main);
      expect(cleaned.refused).toEqual([]);
      expect(cleaned.plans.map(([r]) => r.branch)).toEqual(["moved-now"]);
    } finally {
      git(main, "worktree", "unlock", bare);
      git(main, "worktree", "remove", "--force", bare);
      git(main, "worktree", "remove", "--force", moved);
    }
  });

  (HAS_PTY ? test : test.skip)("refuses x when locked after ./dev ls opened, before modal or any step", () => {
    const w = makeWt("lock-open");
    try {
      const r = runInteractive("before_x", w, "locked while table open");
      expect(r.code).toBe(0);
      expect(r.out).toContain("it is locked — locked while table open");
      expect(r.out).not.toContain("Retire lock-open?");
      expect(calls()).toBe("");
      expect(existsSync(w)).toBe(true);
      expect(existsSync(join(w, ".env.worktree"))).toBe(true);
    } finally {
      git(main, "worktree", "unlock", w);
      git(main, "worktree", "remove", "--force", w);
    }
  });

  (HAS_PTY ? test : test.skip)("refuses y when locked while the confirmation modal was open, before any step", () => {
    const w = makeWt("lock-modal");
    try {
      const r = runInteractive("during_modal", w, "locked during modal");
      expect(r.code).toBe(0);
      expect(r.out).toContain("Retire lock-modal?");
      expect(r.out).toContain("it is locked — locked during modal");
      expect(calls()).toBe("");
      expect(existsSync(w)).toBe(true);
      expect(existsSync(join(w, ".env.worktree"))).toBe(true);
    } finally {
      git(main, "worktree", "unlock", w);
      git(main, "worktree", "remove", "--force", w);
    }
  });
});
