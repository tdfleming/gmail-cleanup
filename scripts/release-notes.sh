#!/usr/bin/env bash
# Prints the release notes for a tag: the download/setup template (.github/release-notes.md),
# then a "What's changed" section taken from the annotated tag's message.
# GitHub's generated changelog is appended by `gh release create --generate-notes`.
#
#   scripts/release-notes.sh v1.2.3
#
# Write the changes in the tag message, as Markdown bullets:
#   git tag -a v1.2.3 -m "- Fixed X" -m "- Added Y"
#   git tag -a v1.2.3 -F changes.md
# The first line is dropped if it's just the version (e.g. "v1.2.3"). Git strips lines starting
# with "#" from tag messages, so use bullets or bold text rather than Markdown headings.
set -euo pipefail

TAG="${1:?usage: scripts/release-notes.sh <tag>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cat "$ROOT/.github/release-notes.md"

if [[ "$(git -C "$ROOT" cat-file -t "refs/tags/$TAG" 2>/dev/null)" != "tag" ]]; then
  echo "warning: $TAG is not an annotated tag; no \"What's changed\" section added." >&2
  exit 0
fi

# Tag message without any signature block, minus a first line that only repeats the version.
MESSAGE="$(git -C "$ROOT" tag -l --format='%(contents)' "$TAG" \
  | sed '/^-----BEGIN [A-Z ]*SIGNATURE-----$/,$d' \
  | awk -v tag="$TAG" 'NR == 1 && ($0 == tag || $0 == substr(tag, 2)) { next } { print }' \
  | sed '/./,$!d' \
  | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')"

if [[ -z "${MESSAGE//[[:space:]]/}" ]]; then
  echo "warning: $TAG has no changes in its message; no \"What's changed\" section added." >&2
  exit 0
fi

printf '\n## What'"'"'s changed in %s\n\n%s\n' "$TAG" "$MESSAGE"
