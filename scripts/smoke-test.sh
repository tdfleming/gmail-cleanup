#!/usr/bin/env bash
# Smoke-tests a compiled gmail-cleanup executable without touching Gmail.
#   scripts/smoke-test.sh <path-to-executable>
set -euo pipefail

BIN="$1"
DATA="$(mktemp -d)"
trap 'rm -rf "$DATA"' EXIT
# On Windows (Git Bash), hand the executable a native path.
if command -v cygpath >/dev/null 2>&1; then DATA_ARG="$(cygpath -w "$DATA")"; else DATA_ARG="$DATA"; fi
export GMAIL_CLEANUP_DIR="$DATA_ARG"

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok - $*"; }

# Runs the executable, capturing combined output and exit code (without tripping set -e).
run() { set +e; OUT="$("$BIN" "$@" </dev/null 2>&1)"; CODE=$?; set -e; }
expect() { # expect <exit-code> <text> <label>
  [[ "$CODE" == "$1" ]] || fail "$3: exit $CODE (expected $1)"$'\n'"$OUT"
  [[ "$OUT" == *"$2"* ]] || fail "$3: output lacks \"$2\""$'\n'"$OUT"
  pass "$3"
}

run --help
expect 0 "gmail-cleanup ui" "--help shows usage"
[[ "$OUT" == *"$DATA_ARG"* ]] || fail "--help does not show the data folder ($DATA_ARG)"$'\n'"$OUT"
pass "--help shows the data folder"

run --history
expect 0 "No runs recorded yet" "--history on an empty folder"

run --undo last
expect 1 "No runs to undo" "--undo last with no runs"

run --undo ../../etc
expect 1 "Invalid run ID" "--undo rejects path-like IDs"

run
expect 1 "Missing OAuth credentials" "dry run without credentials.json"
[[ -f "$DATA/rules.json" ]] || fail "default rules.json was not created in the data folder"
pass "default rules.json created"

run ui
expect 1 "needs an interactive terminal" "ui refuses to start without a terminal"

run --bogus-flag
[[ "$CODE" != 0 ]] || fail "unknown flag was accepted"
pass "unknown flags are rejected"

echo "All smoke tests passed for $BIN"
