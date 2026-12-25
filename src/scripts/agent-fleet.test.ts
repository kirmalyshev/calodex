// `.agent-fleet/retire.sh` drops databases and removes directories, so its refusals are proven on
// a real repository in a temp directory — "would it remove a tree it should keep" is a question
// about git, not about a function's arguments. The worktree's `db.sh` is a stub that records its
// arguments, so the suite needs no Docker, and `origin` is a bare repository next to it, so it
// needs no network either.

import { test, expect, describe, beforeAll, beforeEach, afterAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync, mkdirSync, cpSync, readFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const HAS_PROC_TOOLS = Boolean(Bun.which("lsof")) && Boolean(Bun.which("ps"));

describe(".agent-fleet/retire.sh on a real repository", () => {
  let dir = "", main = "", log = "", stubbin = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  // The stub `gh` and `bun` outrank the real ones: `gh` answers the fixture's PR state from
  // `merged.sha` and `repo view` names the fixture's slug, so no call ever leaves the machine.
  const retire = (args: string[], env: Record<string, string> = {}) => {
    const r = Bun.spawnSync({ cmd: ["sh", join(main, ".agent-fleet", "retire.sh"), ...args], cwd: main, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, PATH: `${stubbin}:${process.env.PATH}`, ...env } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const wt = (name: string) => join(dir, name);
  const addWt = (name: string) => {
    git(main, "worktree", "add", "-q", "-b", name, wt(name));
    return wt(name);
  };
  /** The arguments the stub `db.sh` in each worktree has seen, one call per line. */
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-retire-")));
    main = join(dir, "main");
    log = join(dir, "dbcalls.log");
    stubbin = join(dir, "stubbin");
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    // The generated files a derivation leaves must be ignored, or `git worktree remove` refuses
    // the clean tree for untracked files — the real repository's .gitignore covers the same set.
    writeFileSync(join(main, ".gitignore"), ".env\n.env.worktree\n.eait-slot\n.dev/\nnode_modules/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    // The worktree's own `db.sh`, reduced to what this suite asks of it: record the call, fail
    // when `db-fail` exists so `ready.sh`'s fallback can be proven.
    writeFileSync(join(main, "src", "scripts", "db.sh"),
      `#!/bin/sh\necho "db.sh $@" >> "${log}"\n[ -f "${dir}/db-fail" ] && exit 1\nexit 0\n`);
    chmodSync(join(main, "src", "scripts", "db.sh"), 0o755);
    // `./dev`, the same way: record the call.
    writeFileSync(join(main, "dev"), `#!/bin/sh\necho "dev $@" >> "${log}"\nexit 0\n`);
    chmodSync(join(main, "dev"), 0o755);
    // `gh`: `repo view` gives the fixture's slug; `api …/pulls` is merged only for the sha in
    // `merged.sha`. GH_STUB_FAIL makes every answer an error — "cannot answer" is a refusal,
    // not a pass.
    mkdirSync(stubbin, { recursive: true });
    writeFileSync(join(stubbin, "gh"), `#!/bin/sh
[ -n "\${GH_STUB_FAIL:-}" ] && exit 1
case "$*" in
  *"repo view"*) echo 'kirmalyshev/calodex' ;;
  *"/pulls"*)
    sha=$(printf '%s' "$*" | sed 's/.*commits\\///; s/\\/pulls.*//')
    if [ -f "${dir}/merged.sha" ] && [ "$(cat "${dir}/merged.sha")" = "$sha" ]; then echo '1'; else echo '0'; fi ;;
  *) echo '0' ;;
esac
`);
    chmodSync(join(stubbin, "gh"), 0o755);
    // `bun`: records the call, and reports whether `.env` was already there when `setup` ran —
    // that is the only way to prove the copy comes first.
    writeFileSync(join(stubbin, "bun"), `#!/bin/sh
echo "bun $*" >> "${log}"
if [ "$1" = "src/scripts/dev-env.ts" ] && [ "$2" = "setup" ]; then
  if [ -f .env ]; then echo "setup:saw-env" >> "${log}"; else echo "setup:no-env" >> "${log}"; fi
fi
exit 0
`);
    chmodSync(join(stubbin, "bun"), 0o755);
    // The scripts under test run from wherever they are committed — a copy at the same relative
    // path in the fixture is the same bytes operating on the fixture's worktrees.
    mkdirSync(join(main, ".agent-fleet"), { recursive: true });
    for (const s of ["retire.sh", "ready.sh", "left.sh"]) {
      cpSync(join(import.meta.dir, "..", "..", ".agent-fleet", s), join(main, ".agent-fleet", s));
    }
    writeFileSync(join(main, "a"), "a\n");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  // The stub's log is shared by every worktree the suite makes; a test reads only its own calls.
  beforeEach(() => {
    if (existsSync(log)) rmSync(log);
    if (existsSync(join(dir, "merged.sha"))) rmSync(join(dir, "merged.sha"));
    if (existsSync(join(dir, "db-fail"))) rmSync(join(dir, "db-fail"));
  });

  test("a clean derived worktree retires: its databases dropped, the tree removed", () => {
    const w = addWt("t1");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_t1\nEAIT_TEST_DB_NAME=eait_t1__test\n");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(calls()).toContain("drop --yes");
    expect(existsSync(w)).toBe(false);
  });

  test("a cut-short .env.worktree drops nothing — and never slot 0's databases", () => {
    const w = addWt("short");
    // dev-env.ts writes the file in place; a full disk leaves this before EAIT_DB_NAME.
    writeFileSync(join(w, ".env.worktree"), "EAIT_SLOT=4\n");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("names no database");
    expect(calls()).not.toContain("drop");
    expect(existsSync(w)).toBe(false);
  });

  test("a .env.worktree naming slot 0's databases is refused", () => {
    const w = addWt("slot0");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait\nEAIT_TEST_DB_NAME=eait__test\n");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("slot 0");
    expect(calls()).not.toContain("drop");
    expect(existsSync(w)).toBe(true);
  });

  test("uncommitted changes are refused before anything irreversible", () => {
    const w = addWt("dirty");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_dirty\n");
    writeFileSync(join(w, "new"), "unsaved\n");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("uncommitted");
    expect(calls()).not.toContain("drop");
    expect(existsSync(join(w, "new"))).toBe(true);
  });

  test("unpushed commits not in origin/main are refused", () => {
    const w = addWt("unpushed");
    writeFileSync(join(w, "b"), "b\n");
    git(w, "add", "b");
    git(w, "commit", "-qm", "b");
    const r = retire([w]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not in origin/main");
    expect(existsSync(w)).toBe(true);
  });

  test("a squash-merged worktree whose remote branch is gone retires", () => {
    const w = addWt("squashed");
    writeFileSync(join(w, "a"), "a2\n");
    git(w, "add", "a");
    git(w, "commit", "-qm", "a2");
    git(w, "push", "-q", "origin", "squashed");
    // A squash merge is the same PATCH as a different commit: identical diff, identical patch-id.
    writeFileSync(join(main, "a"), "a2\n");
    git(main, "add", "a");
    git(main, "commit", "-qm", "squashed a2");
    git(main, "push", "-q", "origin", "main");
    git(main, "push", "-q", "origin", "--delete", "squashed");
    // The fleet's scan prunes: the commit is now on no remote, every patch in origin/main.
    git(w, "fetch", "-q", "origin", "--prune");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_squashed\n");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("every patch is in origin/main");
    expect(existsSync(w)).toBe(false);
  });

  test("a two-commit squash merge retires through the merged-PR proof", () => {
    const w = addWt("squash2");
    // TWO commits, so no single patch-id can equal the combined squash commit on main —
    // `git cherry` prints '+' for both and the refusal must fall through to the PR check.
    writeFileSync(join(w, "a"), "a3\n");
    git(w, "add", "a");
    git(w, "commit", "-qm", "a3");
    writeFileSync(join(w, "b"), "b\n");
    git(w, "add", "b");
    git(w, "commit", "-qm", "b");
    git(w, "push", "-q", "origin", "squash2");
    writeFileSync(join(main, "a"), "a3\n");
    writeFileSync(join(main, "b"), "b\n");
    git(main, "add", "a", "b");
    git(main, "commit", "-qm", "squashed a3+b");
    git(main, "push", "-q", "origin", "main");
    git(main, "push", "-q", "origin", "--delete", "squash2");
    git(w, "fetch", "-q", "origin", "--prune");
    // The merged-PR proof: `gh` reports a merged PR whose head is exactly this HEAD.
    writeFileSync(join(dir, "merged.sha"), Bun.spawnSync({ cmd: ["git", "rev-parse", "HEAD"], cwd: w }).stdout.toString().trim());
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_squash2\n");
    const r = retire([w]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("a merged PR names this HEAD");
    expect(calls()).toContain("drop --yes");
    expect(existsSync(w)).toBe(false);
  });

  test("when gh cannot answer, unpushed work is refused", () => {
    const w = addWt("nogh");
    writeFileSync(join(w, "c"), "c\n");
    git(w, "add", "c");
    git(w, "commit", "-qm", "c");
    const r = retire([w], { GH_STUB_FAIL: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("not in origin/main");
    expect(calls()).not.toContain("drop");
    expect(existsSync(w)).toBe(true);
  });

  test("the main checkout is refused", () => {
    const r = retire([main]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("main checkout");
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
    expect(r.out).toContain("stale worktree entry");
  });

  test("--decide=delete takes a tree with uncommitted changes", () => {
    const w = addWt("decide");
    writeFileSync(join(w, "new"), "x\n");
    const r = retire([w, "--decide=delete"]);
    expect(r.code).toBe(0);
    expect(existsSync(w)).toBe(false);
  });

  (HAS_PROC_TOOLS ? test : test.skip)("a process rooted in the tree is refused", () => {
    const w = addWt("busy");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_busy\n");
    const proc = Bun.spawn(["sleep", "60"], { cwd: w });
    try {
      const r = retire([w]);
      expect(r.code).toBe(1);
      expect(r.out).toContain("runs out of");
      expect(existsSync(w)).toBe(true);
      expect(calls()).not.toContain("drop");
    } finally {
      proc.kill();
    }
  });

  (HAS_PROC_TOOLS && Bun.which("bash") ? test : test.skip)(
    "a pidfile-verified own service is not counted as somebody working", () => {
      const w = addWt("svc");
      mkdirSync(join(w, ".dev"));
      // What a backend pidfile names: `bun src/backend/index.ts`. `exec -a` puts that string in
      // argv, which is what `ps -o command=` reports — alive, this service, rooted in the tree.
      const proc = Bun.spawn(["bash", "-c", 'exec -a "bun src/backend/index.ts" sleep 60'], { cwd: w });
      writeFileSync(join(w, ".dev", "backend.pid"), String(proc.pid));
      writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_svc\n");
      try {
        const r = retire([w]);
        expect(r.code).toBe(0);
        expect(calls()).toContain("drop --yes");
        expect(existsSync(w)).toBe(false);
      } finally {
        proc.kill();
      }
    },
  );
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
    writeFileSync(join(main, "dev"), `#!/bin/sh\necho "dev $@" >> "${log}"\nexit 0\n`);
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
