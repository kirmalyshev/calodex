#!/bin/sh
# The fleet runs this in the MAIN checkout to retire a worktree. $1 is the worktree; $2 is
# --decide=delete when its uncommitted changes were accepted for deletion. Exit 0: the worktree
# is gone; anything else is a refusal and what is printed says why.
#
# The steps are the ones `./dev ls` runs on `x` (retirePlan in src/scripts/dev-ls.ts), each the
# TARGET worktree's own command, never a copy: its `./dev down`, its `db.sh drop`, its
# `dev-env.ts clean`, then `git worktree remove`. What this adds is the refusals the fleet does
# not already make — the main checkout, the shell standing in the tree, a live process rooted in
# it, and, because the database drop is the irreversible step, uncommitted or unpushed work when
# --decide=delete has not accepted it.
set -eu
cd "$(dirname "$0")/.."

die() { echo "retire: $*" >&2; exit 1; }

tree=${1:?usage: retire.sh <worktree> [--decide=delete]}
decide=${2:-}
{ [ -z "$decide" ] || [ "$decide" = "--decide=delete" ]; } || die "unknown argument: $decide"

# A registration whose directory is gone is the one case with nothing to refuse: the entry is all
# there is, and clearing it needs --force because git will not remove a tree it cannot see.
if [ ! -d "$tree" ]; then
  git worktree remove --force "$tree"
  echo "retire: cleared the stale worktree entry $tree"
  exit 0
fi
tree=$(cd "$tree" && pwd -P)

main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
main=$(cd "$main" && pwd -P)
[ "$tree" != "$main" ] || die 'refusing: that is the main checkout'

here=$(pwd -P)
case "$here" in "$tree"|"$tree"/*) die "refusing: you are standing in $tree" ;; esac

# A directory whose .git is gone cannot be removed by git and cannot be removed by hand from here
# — nothing this script runs may delete a directory. dev-ls.ts calls this a husk and refuses too.
[ -e "$tree/.git" ] || die "refusing: $tree/.git is gone; delete the directory by hand and the entry clears itself"

# Work that only exists here is refused BEFORE anything irreversible — git's own dirty refusal
# would come after the database was already dropped.
if [ "$decide" != "--decide=delete" ]; then
  dirty=$(git -C "$tree" -c status.showUntrackedFiles=normal status --porcelain --ignore-submodules=none)
  [ -z "$dirty" ] || die "refusing: $tree has uncommitted changes"
  unpushed=$(git -C "$tree" rev-list --count HEAD --not --remotes)
  if [ "$unpushed" != "0" ]; then
    # UNPUSHED IS NOT UNMERGED. This repository squash-merges and deletes the branch, so after a
    # pruning fetch the commits sit on no remote while every patch is in origin/main — the normal
    # end of a fleet worktree. Prove it the way dev-clean.ts's mergedReason does, in the same
    # order: a merged PR, ancestry, then patch-ids. The PR check is LAST only because it is the
    # one that can fail — a network answer is asked after git's own. `git cherry` compares each
    # commit's patch alone, so a squash of TWO OR MORE commits matches none: that is where the PR
    # check earns its place. A stale origin/main can only REFUSE wrongly, never accept wrongly —
    # ancestry and patch-id against a subset of main stay true against the whole of it, and the
    # PR's head must equal this HEAD, so commits added after the merge still refuse.
    git -C "$tree" fetch -q origin 2>/dev/null || true
    merged=1
    if git -C "$tree" rev-parse -q --verify refs/remotes/origin/main >/dev/null 2>&1 &&
       { git -C "$tree" merge-base --is-ancestor HEAD origin/main ||
         ! git -C "$tree" cherry origin/main HEAD | grep -q '^+'; }; then
      merged=0
      how="every patch is in origin/main"
    fi
    if [ "$merged" != 0 ] && command -v gh >/dev/null 2>&1; then
      head=$(git -C "$tree" rev-parse HEAD)
      slug=$(cd "$tree" && gh repo view --json nameWithOwner --jq '.nameWithOwner' 2>/dev/null) || slug=""
      if [ -n "$slug" ]; then
        n=$(gh api "repos/$slug/commits/$head/pulls" \
          --jq 'map(select(.merged_at != null and .head.sha == "'"$head"'")) | length' 2>/dev/null) || n=0
        if [ "$n" -gt 0 ] 2>/dev/null; then
          merged=0
          how="a merged PR names this HEAD"
        fi
      fi
    fi
    if [ "$merged" = 0 ]; then
      echo "retire: $unpushed commit(s) on no remote, but $how — merged"
    else
      die "refusing: $tree has $unpushed unpushed commit(s) not in origin/main and no merged PR names this HEAD"
    fi
  fi
fi

# A tree somebody is working in is refused BEFORE its stack is stopped — checking afterwards would
# have already killed a worker's services and then refused anyway. The worktree's own `./dev`
# services are not "somebody", so the pids its pidfiles name — checked alive AND rooted in the
# tree, a pidfile alone is never trusted — and everything under them come out of the count first.
command -v lsof >/dev/null 2>&1 || die 'refusing: no lsof — cannot say who is in the tree'
command -v ps   >/dev/null 2>&1 || die 'refusing: no ps — cannot say what a pid is running'
own=""
for s in backend web; do
  f="$tree/.dev/$s.pid"
  [ -f "$f" ] || continue
  p=$(cat "$f")
  case "$p" in ''|*[!0-9]*) continue ;; esac
  # Alive AND running THIS service AND rooted in the tree — the same three questions dev.sh asks.
  # Without the middle one a recycled pid under a stale pidfile masks a stranger's process as ours.
  case "$s" in
    backend) needle='src/backend/index\.ts' ;;
    web)     needle='src/frontend/server/index\.ts' ;;
  esac
  ps -o command= -p "$p" 2>/dev/null | grep -qE "$needle" || continue
  d=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)
  case "$d" in "$tree"|"$tree"/*) own="$own $p" ;; esac
done
# Descendants of those pids, one snapshot, bounded — the `sh -c` launcher and the `bun` under it.
if [ -n "$own" ]; then
  snap=$(ps -eo pid,ppid | awk 'NR > 1 { print $1, $2 }')
  gen=$own; depth=0
  while [ -n "$gen" ] && [ "$depth" -lt 12 ]; do
    next=$(echo "$snap" | awk -v ps="$gen" '
      BEGIN { n = split(ps, a, " "); for (i = 1; i <= n; i++) want[a[i]] = 1 }
      $2 in want && $1 != 1 { print $1 }')
    [ -n "$next" ] || break
    own="$own $next"; gen=$next; depth=$((depth + 1))
  done
fi
scan=$(lsof -a -d cwd -Fpn 2>/dev/null || true)
# An empty answer is the failure, not a quiet tree: this process always has a cwd.
[ -n "$scan" ] || die 'refusing: lsof answered nothing — cannot say who is in the tree'
busy=$(echo "$scan" | awk -v root="$tree" '
  /^p/ { pid = substr($0, 2) }
  /^n/ { d = substr($0, 2); if (d == root || index(d, root "/") == 1) print pid }')
for p in $busy; do
  case " $own " in *" $p "*) ;; *)
    echo "retire: refusing — pid $p runs out of $tree: $(ps -o command= -p "$p" 2>/dev/null | head -1)" >&2
    refuse=1 ;;
  esac
done
[ "${refuse:-0}" = 0 ] || exit 1

# Only now. `down` stops just what this worktree's verified pidfiles name; the shared Postgres
# stays up for the other worktrees. A tree with no `.dev` never started anything — and one on a
# branch old enough to lack `dev` has nothing this script can name, so neither gets a call.
if [ -f "$tree/dev" ] && [ -d "$tree/.dev" ]; then
  (cd "$tree" && ./dev down)
fi

# The databases exist only where a derivation happened — and only when `.env.worktree` NAMES
# them. dev-env.ts writes that file in place, so a full disk can leave it empty or cut short;
# db.sh then falls back to slot 0's `eait`/`eait__test` and the drop would take the MAIN
# checkout's data. The name is read exactly as dev-ls.ts's dbNamesOf reads it: required, and
# refused when it names something this repository cannot derive — slot 0's names above all. A
# derived name is `eait_<branch>` and never contains `__test` (the test suffix), which a branch
# cannot produce.
if [ -f "$tree/.env.worktree" ]; then
  db=$(sed -n 's/^EAIT_DB_NAME=//p' "$tree/.env.worktree" | head -1)
  testdb=$(sed -n 's/^EAIT_TEST_DB_NAME=//p' "$tree/.env.worktree" | head -1)
  case "$testdb" in
    "") : ;;
    eait__test) die "refusing: $tree/.env.worktree names slot 0's test database" ;;
    eait_*) ;;
    *) die "refusing: $tree/.env.worktree names a test database that is not this repo's: $testdb" ;;
  esac
  case "$db" in
    "")
      echo "retire: $tree/.env.worktree names no database — dropping nothing; its databases, if any, stay" >&2 ;;
    *__test*|eait__test)
      die "refusing: $tree/.env.worktree names '$db' — not a dev database name this repository derives" ;;
    eait_*)
      [ -f "$tree/src/scripts/db.sh" ] || die "refusing: $tree has no src/scripts/db.sh to drop $db"
      (cd "$tree" && sh src/scripts/db.sh drop --yes) ;;
    *)
      die "refusing: $tree/.env.worktree names '$db' — not a database name this repository derives" ;;
  esac
fi

# The slot claim and the generated env go back; `clean` refuses on its own if a stack is somehow
# still live. After the drop, which reads the file this removes.
if command -v bun >/dev/null 2>&1 && [ -f "$tree/src/scripts/dev-env.ts" ]; then
  (cd "$tree" && bun src/scripts/dev-env.ts clean)
fi

if [ "$decide" = "--decide=delete" ]; then
  git worktree remove --force "$tree"
else
  git worktree remove "$tree"
fi
echo "retire: $tree is gone"
