#!/bin/sh
# The fleet runs this in the main checkout to list what stayed behind. The repository owns the
# inventory; this script only delegates and prints whatever it prints.
set -eu
cd "$(dirname "$0")/.."
exec ./dev left "$@"
