#!/usr/bin/env bash
# Asks Crafterm to close the Claude session of this terminal, once its turn is over.
#
#   crafterm-session-close.sh
#
# Takes no argument: it only ever asks for its own terminal. Crafterm reads the request from
# <state dir>/session-close/<CRAFTERM_PANE_ID>, marks the tab as done and unloads its terminal.
# Nothing is deleted: the session is there again when the terminal is opened.
set -euo pipefail

if [ "$#" -gt 0 ]; then
  echo "usage: crafterm-session-close.sh (no arguments)" >&2
  exit 2
fi

pane="${CRAFTERM_PANE_ID:-}"
if [ -z "$pane" ]; then
  echo "not closed: this is not a Crafterm terminal" >&2
  exit 3
fi
case "$pane" in
  */* | .*)
    echo "not closed: the id of this terminal is not valid" >&2
    exit 3
    ;;
esac

dir="${CRAFTERM_SESSION_CLOSE_DIR:-}"
# A terminal opened before Crafterm knew this folder still knows the one beside it.
if [ -z "$dir" ] && [ -n "${CRAFTERM_WAITING_DIR:-}" ]; then
  dir="$(dirname "$CRAFTERM_WAITING_DIR")/session-close"
fi
if [ -z "$dir" ]; then
  echo "not closed: this Crafterm cannot close sessions, update it first" >&2
  exit 3
fi

mkdir -p "$dir"
tmp="$(mktemp "$dir/.tmp.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
printf '{"v":1,"at":%s}\n' "$(date +%s)" > "$tmp"
mv -f "$tmp" "$dir/$pane"
echo "Crafterm closes this session when the turn is over"
