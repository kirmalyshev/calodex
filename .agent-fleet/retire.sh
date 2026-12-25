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
  [ "$unpushed" = "0" ] || die "refusing: $tree has $unpushed unpushed commit(s)"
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

# The databases exist only where a derivation happened. Without `.env.worktree` their names are
# unknown — db.sh falls back to slot 0's `eait`/`eait__test`, and running it then would drop the
# MAIN checkout's data. retirePlan skips the step for exactly this reason.
if [ -f "$tree/.env.worktree" ]; then
  (cd "$tree" && sh src/scripts/db.sh drop --yes)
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
