// GitHub/git facts about whether worktree commits still exist only locally. Shared by the batch
// verdict (`dev clean`) and the one-tree retire guard; neither shells out differently.

import { sh } from "./dev-ls.ts";

/** `owner/name` of a GitHub origin, or null. */
export function slugOf(path: string): string | null {
  const url = sh(["git", "-C", path, "remote", "get-url", "origin"])?.trim() ?? "";
  const m = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url);
  return m ? m[1]! : null;
}

/** branch → "PR #n merged|closed", for every PR of the repo. Merged wins over closed. */
export function prStates(slug: string | null): Map<string, string> {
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

/** Why HEAD is proven to be in origin/main by git's own objects, or null. */
export function mergedInOriginMain(path: string, branch: string): string | null {
  const b = branch === "HEAD" ? "" : ` (${branch})`;
  if (Bun.spawnSync({ cmd: ["git", "-C", path, "merge-base", "--is-ancestor", "HEAD", "origin/main"] }).success) return `on origin/main${b}`;
  // A squash or rebase merge leaves no ancestry; `git cherry` still sees every patch upstream.
  const cherry = sh(["git", "-C", path, "cherry", "origin/main", "HEAD"]);
  if (cherry !== null && !cherry.split("\n").some((l) => l.startsWith("+"))) return `every commit is in origin/main${b}`;
  return null;
}

/** The batch verdict's merge reason: a branch-level PR state first, then git's own proof. */
export function mergedReason(path: string, branch: string, prs: Map<string, string>): string | null {
  const b = branch === "HEAD" ? "" : ` (${branch})`;
  const pr = prs.get(branch);
  if (pr) return `${pr}${b}`;
  return mergedInOriginMain(path, branch);
}

/**
 * A merged PR whose head is exactly this HEAD, or null. Unlike a branch-name lookup, commits added
 * after the merge cannot inherit the old PR's verdict.
 */
export function mergedPrForHead(path: string, slug: string | null): string | null {
  if (!slug) return null;
  const head = sh(["git", "-C", path, "rev-parse", "HEAD"])?.trim();
  if (!head) return null;
  const json = sh(["gh", "api", `repos/${slug}/commits/${head}/pulls`,
    "--jq", `map(select(.merged_at != null and .head.sha == "${head}")) | length`]);
  return Number((json ?? "0").trim()) > 0 ? "a merged PR names this HEAD" : null;
}

export function unpushedCount(path: string): number | null {
  const n = sh(["git", "-C", path, "rev-list", "--count", "HEAD", "--not", "--remotes"]);
  return n === null ? null : Number(n.trim());
}
