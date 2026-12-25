#!/bin/sh
# The fleet runs this in the main checkout when the disk is short, while agents work.
#
# The repository's own command is the whole answer, and it is deliberately not re-implemented
# here: `./dev clean` prints KEEP/STALE with a reason for each worktree, and retires one only when
# it is merged (on origin/main, every patch in it, or its PR merged or closed), clean, pushed, and
# running nothing but its own stack — which it stops first. Its steps end in a database drop, so
# every question it cannot answer (git did not answer, a process list that could not be read) is a
# KEEP, not a guess. Stale registrations whose directories are gone are cleared the same way.
#
# What it never touches: the shared Postgres container `eait-db` and its `eait-pgdata` volume —
# the sibling monorepo's stack uses them too (docker-compose.yml says why) — and any worktree a
# process still runs out of.
set -eu
cd "$(dirname "$0")/.."
exec ./dev clean
