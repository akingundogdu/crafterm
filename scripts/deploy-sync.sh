#!/usr/bin/env bash
# Bring the checkout up to date before a deploy: pull the current branch, then
# install dependencies when the lock file changed. deploy.sh builds whatever is
# checked out, so without this a stale local branch installs an old version.
# Usage: called by scripts/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/.."

# The in-app update has no terminal, so a credential prompt would hang: fail instead.
export GIT_TERMINAL_PROMPT=0

# Stops here, with git's own message, when git cannot read the repo.
git rev-parse --git-dir >/dev/null

# Decide by the branch's configuration, not by resolving @{upstream}: that also fails
# when the upstream was deleted and pruned, which must stop the deploy.
branch="$(git symbolic-ref --quiet --short HEAD || true)"
if [[ -n "${branch}" ]] && git config --get "branch.${branch}.merge" >/dev/null; then
  echo "▸ Pulling latest changes…"
  # A failed pull stops the deploy: going on would build old code. --ff-only never
  # rewrites or discards local work.
  # The low speed limit ends a stalled transfer after 30 seconds: the in-app update
  # dialog has no way out while this runs.
  git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 pull --ff-only
else
  echo "▸ No upstream branch, nothing to pull: building the local checkout as it is"
fi

# npm writes the marker on every install, so an older or missing one means the
# dependencies are behind the lock file. "npm ci" never modifies the lock file, which
# would block the next pull.
if [[ package-lock.json -nt node_modules/.package-lock.json ]]; then
  echo "▸ Installing dependencies…"
  npm ci
fi
