#!/bin/sh
# Prepare a NEW worktree before work starts. $1 is the worktree. Writes only inside $1.
#
# Every value here is the repository's own derivation — `src/scripts/dev-env.ts` computes the
# slot, the ports and both database names, and this script computes none of them.
set -eu
[ $# -eq 1 ] || { echo "usage: ./dev ready <worktree>" >&2; exit 2; }
cd "$1"

# `.env` carries what the checkout cannot — API keys and anything put there by hand. The main
# worktree's copy is the source; it is copied BEFORE `dev-env.ts setup`, because setup rewrites
# only the keys it derives and carries everything else across. Copying afterwards would put slot
# 0's derived values back on top of this worktree's.
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
if [ ! -f .env ] && [ -f "$main/.env" ] && [ "$(pwd -P)" != "$main" ]; then
  echo '→ .env from the main worktree (keys; ./dev env setup rewrites the derived ones)'
  cp "$main/.env" .env
fi

# Dependencies, then this worktree's own slot — the same two steps `./dev up` runs as `ensure_env`,
# spelled out so a failure here names what failed.
[ -d node_modules ] || { echo '→ bun install'; bun install; }
bun src/scripts/dev-env.ts setup

# And this worktree's two databases, so the first `./dev up` or `./dev test` does not wait on
# them. The Postgres is one shared container (`name: eait-dev` in docker-compose.yml); what this
# creates is only this worktree's pair. A machine without Docker still gets a ready checkout —
# every command that needs the databases creates them.
if sh src/scripts/db.sh up; then
  # The development accounts, including the admin one that opens /admin. Idempotent.
  ./dev seed || echo 'ready: `./dev seed` failed — run it again once the stack is up' >&2
else
  echo 'ready: Postgres did not come up — databases were not created; `./dev up` does that on first start' >&2
fi
