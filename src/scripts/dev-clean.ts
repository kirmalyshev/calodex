// `./dev clean [--yes]` — retire every worktree of this repo that is finished.
//
//   bun src/scripts/dev-clean.ts          dry run: one KEEP/STALE line per worktree, and the plan
//   bun src/scripts/dev-clean.ts --yes    apply the plan
//
// Ported from the private monorepo's `./dev clean` and its `worktree-sweep` verdict (the same
// `KEEP|STALE <path> <reason>` shape, so one fleet host reads both the same way). What is kept is
// the part this repo has: worktrees, their stacks and their databases. Simulators, DerivedData and
// Maestro runs do not exist here.
//
// STALE needs ALL of: not the main checkout and not the one you stand in, a clean tree (untracked
// files count), no process rooted in it other than its own `./dev` services, every commit on a
// remote, and merged — on origin/main, every patch in origin/main, or its PR merged or closed.
// Anything that cannot be asked is a KEEP: "git did not answer" and "nothing to lose" must not
// resolve the same way when the next step drops a database.
//
// RETIRING IS `dev-ls.ts`'s `retirePlan`, the same steps `./dev ls`'s `x` key runs: the worktree's
// own `./dev down`, its own `db.sh drop --yes`, its own `dev-env.ts clean`, then `git worktree
// remove` (never `--force`, so git itself refuses a tree that changed since the verdict). Every
// cache `./dev` creates — `.dev/` (pidfiles, logs), `.env.worktree`, `.eait-slot`, `.e2e-tmp/` —
// lives inside the worktree and goes with it.
//
// NOT an orphan-database sweep: the Postgres container is `eait-dev`, which the monorepo's stack
// shares, and its worktree databases are `eait_<branch>` too — a name here cannot tell whose it is.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, retireBlocker, retirePlan, sh, type Row, type Step } from "./dev-ls.ts";
import { parseWorktrees } from "./dev-env.ts";

export interface Facts {
  /** `retireBlocker`: main checkout, the cwd, a husk, a dirty or unreadable tree. */
  blocker: string | null;
  exists: boolean;
  /** Processes rooted in the tree that are not its own `./dev` services; null = unreadable. */
  procs: string[] | null;
  /** Why it is merged, or null. */
  merged: string | null;
  /** Commits on no remote; null = unreadable. */
  unpushed: number | null;
}

export function verdict(f: Facts): { stale: boolean; reason: string } {
  const keep = (reason: string) => ({ stale: false, reason });
  if (f.blocker) return keep(f.blocker);
  // Nothing left to lose: the entry is all there is, and retire clears just that entry.
  if (!f.exists) return { stale: true, reason: "directory gone" };
  if (f.procs === null) return keep("its processes could not be listed");
  if (f.procs.length > 0) return keep(`live process: ${f.procs.join(", ")}`);
  if (f.unpushed === null) return keep("its unpushed commits could not be counted");
  if (f.unpushed > 0) return keep(`${f.unpushed} unpushed commit(s)`);
  if (f.merged === null) return keep("unmerged");
  return { stale: true, reason: f.merged };
}

/** Every process's working directory, machine-wide; null when `lsof` cannot answer. */
function cwds(): Array<{ pid: number; dir: string }> | null {
  // Not `sh`: `lsof` exits 1 whenever one process may not be inspected, with the rest answered.
  // An EMPTY answer is the failure — this very process always has a cwd.
  const text = Bun.spawnSync({ cmd: ["lsof", "-a", "-d", "cwd", "-Fpn"], stdout: "pipe", stderr: "ignore" }).stdout.toString();
  const out: Array<{ pid: number; dir: string }> = [];
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) out.push({ pid, dir: line.slice(1) });
  }
  return out.length > 0 ? out : null;
}

function processTable(): Map<number, { ppid: number; command: string }> {
  const out = new Map<number, { ppid: number; command: string }>();
  for (const line of (sh(["ps", "-eo", "pid=,ppid=,command="]) ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3]! });
  }
  return out;
}

/** The row's live `./dev` services and everything under them: `./dev down` stops those. */
function ownServicePids(r: Row, ps: Map<number, { ppid: number; command: string }>): Set<number> {
  const own = new Set<number>();
  for (const s of ["backend", "web"] as const) {
    if (r.states[s] !== "up" && r.states[s] !== "starting") continue;
    const pid = Number(readFileSync(join(r.path, ".dev", `${s}.pid`), "utf8").trim());
    if (pid > 0) own.add(pid);
  }
  // Descendants, to a fixed point: the launching `sh -c` and the `bun` under it.
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, p] of ps) if (own.has(p.ppid) && !own.has(pid)) { own.add(pid); grew = true; }
  }
  return own;
}

const inside = (dir: string, root: string) => dir === root || dir.startsWith(root + "/");

/** `owner/name` of a GitHub origin, or null. */
function slugOf(path: string): string | null {
  const url = sh(["git", "-C", path, "remote", "get-url", "origin"])?.trim() ?? "";
  const m = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url);
  return m ? m[1]! : null;
}

/** branch → "PR #n merged|closed", for every PR of the repo. Merged wins over closed. */
function prStates(slug: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!slug) return out;
  const json = sh(["gh", "pr", "list", "-R", slug, "--state", "all", "--limit", "1000", "--json", "headRefName,state,number"]);
  for (const pr of JSON.parse(json ?? "[]") as Array<{ headRefName: string; state: string; number: number }>) {
    if (pr.state !== "MERGED" && pr.state !== "CLOSED") continue;
    if (out.get(pr.headRefName)?.includes("merged")) continue;
    out.set(pr.headRefName, `PR #${pr.number} ${pr.state.toLowerCase()}`);
  }
  return out;
}

function mergedReason(path: string, branch: string, prs: Map<string, string>): string | null {
  const b = branch === "HEAD" ? "" : ` (${branch})`;
  const pr = prs.get(branch);
  if (pr) return `${pr}${b}`;
  if (Bun.spawnSync({ cmd: ["git", "-C", path, "merge-base", "--is-ancestor", "HEAD", "origin/main"] }).success) return `on origin/main${b}`;
  // A squash or rebase merge leaves no ancestry; `git cherry` still sees every patch upstream.
  const cherry = sh(["git", "-C", path, "cherry", "origin/main", "HEAD"]);
  if (cherry !== null && !cherry.split("\n").some((l) => l.startsWith("+"))) return `every commit is in origin/main${b}`;
  return null;
}

function unpushedCount(path: string): number | null {
  const n = sh(["git", "-C", path, "rev-list", "--count", "HEAD", "--not", "--remotes"]);
  return n === null ? null : Number(n.trim());
}

if (import.meta.main) {
  const apply = process.argv.includes("--yes");
  const bad = process.argv.slice(2).filter((a) => a !== "--yes");
  if (bad.length > 0) { console.error(`dev clean: unknown argument ${bad[0]} (usage: ./dev clean [--yes])`); process.exit(2); }

  const entries = parseWorktrees(sh(["git", "worktree", "list", "--porcelain"]) ?? "");
  if (entries.length === 0) { console.error("dev clean: not inside a git repository with worktrees"); process.exit(1); }
  const mainPath = entries[0]!.path;
  const cwd = process.cwd();
  // One fetch for all of them — worktrees share the object store — so "merged" is today's answer.
  if (!Bun.spawnSync({ cmd: ["git", "-C", mainPath, "fetch", "-q", "origin"], stderr: "pipe" }).success) {
    console.error("dev clean: `git fetch origin` failed — merged/unpushed would be stale answers, refusing");
    process.exit(1);
  }
  const prs = prStates(slugOf(mainPath));
  const ps = processTable();
  const dirs = cwds();

  const plans: Array<[Row, Step[]]> = [];
  for (const r of build(entries)) {
    const own = ownServicePids(r, ps);
    const blocker = retireBlocker(r, mainPath, cwd);
    const v = verdict({
      blocker,
      exists: r.exists,
      procs: blocker || !r.exists ? [] : dirs === null ? null : dirs
        .filter((d) => inside(d.dir, r.path) && d.pid !== process.pid && !own.has(d.pid))
        .map((d) => `pid ${d.pid} ${(ps.get(d.pid)?.command ?? "?").split(" ")[0]!.split("/").pop()}`),
      merged: blocker || !r.exists ? null : mergedReason(r.path, r.branch, prs),
      unpushed: blocker || !r.exists ? 0 : unpushedCount(r.path),
    });
    console.log(`${v.stale ? "STALE" : "KEEP "} ${r.path}  ${v.reason}`);
    if (!v.stale) continue;
    const steps = retirePlan(r, mainPath);
    const w = Math.max(...steps.map((s) => s.label.length));
    for (const s of steps) console.log(`  ${s.label.padEnd(w)}  ${s.cmd.join(" ")}`);
    plans.push([r, steps]);
  }

  if (!apply) {
    console.log(plans.length ? "\ndry run: nothing was changed — ./dev clean --yes applies it" : "\nnothing to retire");
    process.exit(0);
  }
  let failed = 0;
  for (const [r, steps] of plans) {
    const name = r.branch;
    for (const s of steps) {
      const res = Bun.spawnSync({ cmd: s.cmd, cwd: s.cwd, stdout: "pipe", stderr: "pipe" });
      if (res.success) { console.log(`✓ ${name}: ${s.label}`); continue; }
      // Stop THIS worktree at its first failure: the steps end in something irreversible.
      const why = (res.stderr.toString() || res.stdout.toString()).trim().split("\n").pop() ?? "failed";
      console.log(`✗ ${name}: ${s.label} — ${why}`);
      failed++;
      break;
    }
  }
  process.exit(failed ? 1 : 0);
}
