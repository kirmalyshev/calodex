// `./dev clean` — retire every worktree of this repo that is finished. It applies at once: one
// KEEP/STALE line per worktree, then each STALE one's steps as they run. `--yes` is accepted and
// does nothing, so callers written for the old dry-run mode keep working.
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

import { build, retireBlocker, sh, type Row } from "./dev-ls.ts";
import { parseWorktrees } from "./dev-env.ts";
import { runRetire } from "./dev-retire.ts";
import { foreignProcesses, readProcessScan } from "./dev-procs.ts";
import { mergedReason, prStates, slugOf, unpushedCount } from "./dev-work.ts";

export interface Facts {
  /** `retireBlocker`: main checkout, the cwd, a husk, unsafe database names, a dirty or unreadable tree. */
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

if (import.meta.main) {
  const bad = process.argv.slice(2).filter((a) => a !== "--yes");
  if (bad.length > 0) { console.error(`dev clean: unknown argument ${bad[0]} (usage: ./dev clean)`); process.exit(2); }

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
  const scan = readProcessScan();

  const plans: Row[] = [];
  for (const r of build(entries)) {
    const blocker = retireBlocker(r, mainPath, cwd);
    const v = verdict({
      blocker,
      exists: r.exists,
      procs: blocker || !r.exists ? [] : foreignProcesses(r, scan),
      merged: blocker || !r.exists ? null : mergedReason(r.path, r.branch, prs),
      unpushed: blocker || !r.exists ? 0 : unpushedCount(r.path),
    });
    console.log(`${v.stale ? "STALE" : "KEEP "} ${r.path}  ${v.reason}`);
    if (!v.stale) continue;
    plans.push(r);
  }

  if (plans.length === 0) console.log("\nnothing to retire");
  let failed = 0;
  for (const r of plans) {
    // Stop THIS worktree at its first failure: the steps end in something irreversible. The
    // executor is `dev-retire.ts`'s, so clean and one-tree retire cannot drift apart.
    if (!runRetire(r, mainPath)) failed++;
  }
  process.exit(failed ? 1 : 0);
}
