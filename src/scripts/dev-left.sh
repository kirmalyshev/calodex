#!/bin/sh
# List what stayed behind: one line for each thing that belongs to NO existing worktree, as
# "<bytes or -> <name>". Prints nothing when nothing is left. Deletes nothing.
#
# Two provable leftovers:
#   - a worktree registration whose directory is gone, or whose .git is (a husk — git cannot
#     remove it; `git worktree prune` clears the entry once the directory is gone);
#   - a directory sitting next to a registered worktree that this repository marked as its own —
#     it holds `.eait-slot` or `.env.worktree` (both written only by src/scripts/dev-env.ts) or
#     the `dev` + `src/scripts/dev-env.ts` pair — yet no registration names.
#
# Databases are NOT listed: the Postgres container is shared with the sibling monorepo and its
# worktree databases carry the same `eait_<branch>` naming, so a name cannot say whose it is —
# dev-clean.ts declines the same sweep for the same reason. The shared container and volume are
# infra, not leftovers.
set -eu
[ $# -eq 0 ] || { echo "usage: ./dev left" >&2; exit 2; }
registered=$(git worktree list --porcelain | sed -n 's/^worktree //p')

# Registered paths that no longer stand, or stand without their .git.
echo "$registered" | while IFS= read -r w; do
  [ -n "$w" ] || continue
  if [ ! -d "$w" ]; then printf -- "- %s\n" "$w"
  elif [ ! -e "$w/.git" ]; then printf -- "- %s (no .git — a husk)\n" "$w"
  fi
done

# Directories beside linked worktrees that carry this repository's mark but no registration. Only
# parents that hold a linked worktree are scanned — the main checkout's parent is other projects.
echo "$registered" | tail -n +2 | while IFS= read -r w; do
  [ -n "$w" ] || continue
  dirname "$w"
done | sort -u | while IFS= read -r parent; do
  [ -d "$parent" ] || continue
  for d in "$parent"/*/; do
    d=${d%/}
    echo "$registered" | grep -qxF "$d" && continue
    # `.eait-slot` or the `dev` + `dev-env.ts` pair: marks only this repository writes. A bare
    # `.env.worktree` is not — another project can generate a file of that name.
    if [ -f "$d/.eait-slot" ] ||
       { [ -f "$d/dev" ] && [ -f "$d/src/scripts/dev-env.ts" ]; }; then
      # $1 *= 1024 rather than printing $2: a path with a space must not lose its tail.
      du -sk "$d" 2>/dev/null | awk '{ $1 *= 1024; print }' || printf -- "- %s\n" "$d"
    fi
  done
done
