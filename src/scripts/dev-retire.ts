// `./dev retire <worktree>` — retire ONE registered worktree of this repository.
//
// The steps are not reimplemented here: they are `dev-ls.ts`'s `retirePlan`, the same plan
// `./dev clean` runs for a stale tree and `./dev ls` runs on `x` — the target's own `./dev down`,
// its `db.sh drop --yes`, its `dev-env.ts clean`, then `git worktree remove`.
//
// UNPUSHED COMMITS AND OCCUPANTS ARE JUDGED HERE, before `down`: agent-fleet's repository scan
// does not cover the tree's own HEAD, and its `stands_in` covers agents and shells rather than
// every editor or test run. Uncommitted work and fleet-wide locking remain the caller's guards —
// the fleet re-reads dirt immediately before this hook and passes `--decide=delete` only after a
// decision. What also stays here is what neither caller can know better than the repository: the
// target must be one of this repo's registered worktrees, never the main checkout or the checkout
// you stand in, never a husk git cannot remove, and its `.env.worktree` must not name slot 0's or
// another database.

import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { build, localRetireBlocker, retireDatabases, retirePlan, sh, type Row, type Step } from "./dev-ls.ts";
import { parseWorktrees } from "./dev-env.ts";
import { foreignProcesses, readProcessScan } from "./dev-procs.ts";
import { mergedInOriginMain, mergedPrForHead, slugOf, unpushedCount } from "./dev-work.ts";

/** Run a retire plan exactly as `./dev clean` does: stop the tree at its first failed step. */
export function runSteps(name: string, steps: Step[]): boolean {
  for (const s of steps) {
    const res = Bun.spawnSync({ cmd: s.cmd, cwd: s.cwd, stdout: "pipe", stderr: "pipe" });
    if (res.success) { console.log(`✓ ${name}: ${s.label}`); continue; }
    const why = (res.stderr.toString() || res.stdout.toString()).trim().split("\n").pop() ?? "failed";
    console.log(`✗ ${name}: ${s.label} — ${why}`);
    return false;
  }
  return true;
}

/** The one shared retire execution: the plan, its database warning, then the steps. */
export function runRetire(r: Row, here: string, force = false): boolean {
  const warning = retireDatabases(r.path).warning;
  if (warning) console.error(`${r.branch}: ${warning}`);
  return runSteps(r.branch, retirePlan(r, here, force));
}

function physical(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

function keyOf(path: string, cwd: string): string {
  return physical(path.startsWith("/") ? path : resolve(cwd, path));
}

function usage(): never {
  console.error("usage: ./dev retire <worktree> [--decide=delete]");
  process.exit(2);
}

export function retireTarget(input: string, decideDelete: boolean, cwd = process.cwd()): number {
  const entries = parseWorktrees(sh(["git", "worktree", "list", "--porcelain"], cwd) ?? "");
  if (entries.length === 0) {
    console.error("dev retire: not inside a git repository with worktrees");
    return 1;
  }
  const rows = build(entries);
  const wanted = keyOf(input, cwd);
  const row = rows.find((r) => keyOf(r.path, cwd) === wanted);
  if (!row) {
    console.error(`dev retire: refusing — ${input} is not a registered worktree of this repository`);
    return 1;
  }
  const mainPath = physical(entries[0]!.path);
  const blocker = localRetireBlocker(row, mainPath, physical(cwd));
  if (blocker) {
    console.error(`dev retire: refusing — ${blocker}`);
    return 1;
  }

  if (row.exists) {
    const procs = foreignProcesses(row, readProcessScan());
    if (procs === null) {
      console.error("dev retire: refusing — its processes could not be listed");
      return 1;
    }
    if (procs.length > 0) {
      console.error(`dev retire: refusing — live process: ${procs.join(", ")}`);
      return 1;
    }

    const unpushed = unpushedCount(row.path);
    if (unpushed === null) {
      console.error("dev retire: refusing — its unpushed commits could not be counted");
      return 1;
    }
    if (unpushed > 0) {
      // Best-effort: a stale origin/main can only refuse wrongly through ancestry or patch-id,
      // never accept wrongly — what is in a subset of main is in the whole of it.
      Bun.spawnSync({ cmd: ["git", "-C", row.path, "fetch", "-q", "origin"], stdout: "ignore", stderr: "ignore" });
      const merged = mergedInOriginMain(row.path, row.branch) ?? mergedPrForHead(row.path, slugOf(mainPath));
      if (!merged) {
        console.error(`dev retire: refusing — ${unpushed} unpushed commit(s) not in origin/main and no merged PR names this HEAD`);
        return 1;
      }
      console.error(`dev retire: ${unpushed} commit(s) on no remote, but ${merged} — merged`);
    }
  }
  if (!runRetire(row, mainPath, decideDelete)) return 1;
  console.log(`dev retire: ${row.path} is gone`);
  return 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 2) usage();
  if (args.length === 2 && args[1] !== "--decide=delete") usage();
  if (!existsSync(".git")) {
    console.error("dev retire: run it from a checkout of this repository");
    process.exit(1);
  }
  process.exit(retireTarget(args[0]!, args.length === 2));
}
