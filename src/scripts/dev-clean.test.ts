// `./dev clean` must never retire a worktree that holds work. The pure verdict is proven on facts;
// the whole command is proven on a real repository in a temp directory, because "would it remove a
// dirty tree" is a question about git, not about a function's arguments.

import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { verdict, type Facts } from "./dev-clean.ts";

const done: Facts = { blocker: null, exists: true, procs: [], merged: "on origin/main", unpushed: 0 };

describe("verdict", () => {
  test("a merged, clean, pushed, idle worktree is STALE", () => {
    expect(verdict(done)).toEqual({ stale: true, reason: "on origin/main" });
  });
  test("a dirty worktree is KEPT even when merged", () => {
    expect(verdict({ ...done, blocker: "it has 1 uncommitted change" })).toEqual({ stale: false, reason: "it has 1 uncommitted change" });
  });
  test("an unmerged worktree is KEPT", () => {
    expect(verdict({ ...done, merged: null })).toEqual({ stale: false, reason: "unmerged" });
  });
  test("unpushed commits keep it even when merged", () => {
    expect(verdict({ ...done, unpushed: 2 })).toEqual({ stale: false, reason: "2 unpushed commit(s)" });
  });
  test("a live process keeps it", () => {
    expect(verdict({ ...done, procs: ["pid 7 claude"] })).toEqual({ stale: false, reason: "live process: pid 7 claude" });
  });
  test("a question git could not answer keeps it", () => {
    expect(verdict({ ...done, unpushed: null }).stale).toBe(false);
    expect(verdict({ ...done, procs: null }).stale).toBe(false);
  });
  test("a worktree whose directory is gone is STALE whatever else", () => {
    expect(verdict({ ...done, exists: false, merged: null, unpushed: null, procs: null }))
      .toEqual({ stale: true, reason: "directory gone" });
  });
});

describe("./dev clean on a real repository", () => {
  let dir = "";
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const clean = (...args: string[]) => {
    const r = Bun.spawnSync({ cmd: ["bun", join(import.meta.dir, "dev-clean.ts"), ...args], cwd: join(dir, "main"), stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const wt = (name: string) => join(dir, name);

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-clean-")));
    git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "clone", "-q", "origin.git", "main");
    const main = join(dir, "main");
    writeFileSync(join(main, "a"), "a\n");
    git(main, "add", "a");
    git(main, "commit", "-qm", "a");
    git(main, "push", "-q", "origin", "main");
    // Merged and clean: the one to retire.
    git(main, "worktree", "add", "-q", "-b", "done", wt("done"));
    // Merged but dirty: work that exists nowhere else.
    git(main, "worktree", "add", "-q", "-b", "dirty", wt("dirty"));
    writeFileSync(join(wt("dirty"), "new"), "unsaved\n");
    // Pushed but never merged.
    git(main, "worktree", "add", "-q", "-b", "unmerged", wt("unmerged"));
    writeFileSync(join(wt("unmerged"), "b"), "b\n");
    git(wt("unmerged"), "add", "b");
    git(wt("unmerged"), "commit", "-qm", "b");
    git(wt("unmerged"), "push", "-q", "origin", "unmerged");
    // Merged, clean and pushed but LOCKED — a deliberate "do not touch" that outranks finished work.
    git(main, "worktree", "add", "-q", "-b", "locked", wt("locked"));
    git(main, "worktree", "lock", "--reason", "an agent is working here", wt("locked"));
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  test("with no flag it retires the stale worktree, keeps the rest and says why", () => {
    const { code, out } = clean();
    expect(code).toBe(0);
    expect(out).toContain(`KEEP  ${join(dir, "main")}  it is the main worktree`);
    expect(out).toContain(`STALE ${wt("done")}  on origin/main (done)`);
    expect(out).toContain("✓ done: remove the worktree");
    expect(out).toContain(`KEEP  ${wt("dirty")}  it has 1 uncommitted change`);
    expect(out).toContain(`KEEP  ${wt("unmerged")}  unmerged`);
    expect(out).toContain(`KEEP  ${wt("locked")}  it is locked — an agent is working here`);
    expect(existsSync(wt("locked"))).toBe(true);
    expect(out).not.toContain("dry run");
    expect(existsSync(wt("done"))).toBe(false);
    expect(existsSync(join(wt("dirty"), "new"))).toBe(true);
    expect(existsSync(wt("unmerged"))).toBe(true);
  });

  test("--yes is still accepted, as a no-op", () => {
    const { code, out } = clean("--yes");
    expect(code).toBe(0);
    expect(out).toContain("nothing to retire");
    expect(existsSync(wt("unmerged"))).toBe(true);
  });
});
