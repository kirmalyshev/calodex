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
  let dir = "", main = "", log = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const retire = (...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["sh", join(main, ".agent-fleet", "retire.sh"), ...args], cwd: main, stdout: "pipe", stderr: "pipe" });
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
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    // The generated files a derivation leaves must be ignored, or `git worktree remove` refuses
    // the clean tree for untracked files — the real repository's .gitignore covers the same set.
    writeFileSync(join(main, ".gitignore"), ".env\n.env.worktree\n.eait-slot\n.dev/\nnode_modules/\n");
    mkdirSync(join(main, "src", "scripts"), { recursive: true });
    // The worktree's own `db.sh`, reduced to the one thing this suite asks of it.
    writeFileSync(join(main, "src", "scripts", "db.sh"), `#!/bin/sh\necho "$@" >> "${log}"\n`);
    chmodSync(join(main, "src", "scripts", "db.sh"), 0o755);
    // The script under test runs from wherever it is committed — a copy at the same relative path
    // in the fixture is the same bytes operating on the fixture's worktrees.
    mkdirSync(join(main, ".agent-fleet"), { recursive: true });
    cpSync(join(import.meta.dir, "..", "..", ".agent-fleet", "retire.sh"), join(main, ".agent-fleet", "retire.sh"));
    writeFileSync(join(main, "a"), "a\n");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "init");
    git(main, "push", "-q", "origin", "main");
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  // The stub's log is shared by every worktree the suite makes; a test reads only its own calls.
  beforeEach(() => { if (existsSync(log)) rmSync(log); });

  test("a clean derived worktree retires: its databases dropped, the tree removed", () => {
    const w = addWt("t1");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_t1\nEAIT_TEST_DB_NAME=eait_t1__test\n");
    const r = retire(w);
    expect(r.code).toBe(0);
    expect(calls()).toContain("drop --yes");
    expect(existsSync(w)).toBe(false);
  });

  test("a cut-short .env.worktree drops nothing — and never slot 0's databases", () => {
    const w = addWt("short");
    // dev-env.ts writes the file in place; a full disk leaves this before EAIT_DB_NAME.
    writeFileSync(join(w, ".env.worktree"), "EAIT_SLOT=4\n");
    const r = retire(w);
    expect(r.code).toBe(0);
    expect(r.out).toContain("names no database");
    expect(calls()).not.toContain("drop");
    expect(existsSync(w)).toBe(false);
  });

  test("a .env.worktree naming slot 0's databases is refused", () => {
    const w = addWt("slot0");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait\nEAIT_TEST_DB_NAME=eait__test\n");
    const r = retire(w);
    expect(r.code).toBe(1);
    expect(r.out).toContain("slot 0");
    expect(calls()).not.toContain("drop");
    expect(existsSync(w)).toBe(true);
  });

  test("uncommitted changes are refused before anything irreversible", () => {
    const w = addWt("dirty");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_dirty\n");
    writeFileSync(join(w, "new"), "unsaved\n");
    const r = retire(w);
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
    const r = retire(w);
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
    const r = retire(w);
    expect(r.code).toBe(0);
    expect(r.out).toContain("every patch is in origin/main");
    expect(existsSync(w)).toBe(false);
  });

  test("the main checkout is refused", () => {
    const r = retire(main);
    expect(r.code).toBe(1);
    expect(r.out).toContain("main checkout");
  });

  test("a directory whose .git is gone is refused — git cannot remove it", () => {
    const w = addWt("husk");
    rmSync(join(w, ".git"));
    const r = retire(w);
    expect(r.code).toBe(1);
    expect(r.out).toContain(".git");
    rmSync(w, { recursive: true, force: true });
    git(main, "worktree", "prune");
  });

  test("a stale registration whose directory is gone is cleared", () => {
    const w = addWt("gone");
    rmSync(w, { recursive: true, force: true });
    const r = retire(w);
    expect(r.code).toBe(0);
    expect(r.out).toContain("stale worktree entry");
  });

  test("--decide=delete takes a tree with uncommitted changes", () => {
    const w = addWt("decide");
    writeFileSync(join(w, "new"), "x\n");
    const r = retire(w, "--decide=delete");
    expect(r.code).toBe(0);
    expect(existsSync(w)).toBe(false);
  });

  (HAS_PROC_TOOLS ? test : test.skip)("a process rooted in the tree is refused", () => {
    const w = addWt("busy");
    writeFileSync(join(w, ".env.worktree"), "EAIT_DB_NAME=eait_busy\n");
    const proc = Bun.spawn(["sleep", "60"], { cwd: w });
    try {
      const r = retire(w);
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
        const r = retire(w);
        expect(r.code).toBe(0);
        expect(calls()).toContain("drop --yes");
        expect(existsSync(w)).toBe(false);
      } finally {
        proc.kill();
      }
    },
  );
});
