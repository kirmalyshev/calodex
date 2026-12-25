#!/bin/sh
# The fleet runs this in the main checkout to retire a worktree. The repository owns the steps;
# the fleet owns the work, occupancy and locking guards. Exit 0 means the worktree is gone; any
# other status is the refusal `./dev retire` printed.
set -eu
cd "$(dirname "$0")/.."
exec ./dev retire "$@"
