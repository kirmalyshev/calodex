#!/bin/sh
# The fleet runs this in a new worktree before the agent starts. The repository owns what ready
# means; a non-zero exit still fails the spawn.
set -eu
cd "$(dirname "$0")/.."
exec ./dev ready "$@"
