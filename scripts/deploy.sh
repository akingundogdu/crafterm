#!/usr/bin/env bash
# Pull the latest version, build it and replace the installed /Applications/Crafterm.app.
# Stops when the pull fails.
# Usage: npm run deploy
set -euo pipefail

cd "$(dirname "$0")/.."

# Sync first, then start over: the pull can change this file, and bash reads a script
# while it runs. --synced marks the second run, which is the version just pulled.
if [[ "${1:-}" != "--synced" ]]; then
  bash scripts/deploy-sync.sh
  exec bash scripts/deploy.sh --synced
fi

APP_NAME="Crafterm"
DEST="/Applications/${APP_NAME}.app"
QUIT_TIMEOUT_S=60
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

# Waits until the main process of the installed app has ended. Fails when it still runs after the
# timeout, and when that cannot be told. Never kills it: the user's sessions run in it.
wait_until_quit() {
  local waited=0 status
  while true; do
    status=0
    # -a: without it pgrep leaves out its own ancestors, so the app when this runs in its terminal.
    pgrep -a -f "^${DEST}/Contents/MacOS/${APP_NAME}( |\$)" >/dev/null || status=$?
    if ((status == 1)); then return 0; fi
    if ((status > 1)); then
      echo "✗ Could not check whether ${APP_NAME} still runs (pgrep: ${status})" >&2
      return 1
    fi
    if ((waited >= QUIT_TIMEOUT_S)); then
      echo "✗ ${APP_NAME} still runs after ${waited}s" >&2
      return 1
    fi
    if ((waited > 0 && waited % 10 == 0)); then echo "  still waiting for it to quit (${waited}s)…"; fi
    sleep 1
    waited=$((waited + 1))
  done
}

echo "▸ Building renderer/main/preload…"
npm run build

# Stamp the build with the git state it was packaged from so the running app can
# tell when the repo has moved ahead (drives the "redeploy needed" version chip).
echo "▸ Stamping build info…"
COMMIT="$(git rev-parse HEAD 2>/dev/null || echo '')"
COMMIT_COUNT="$(git rev-list --count HEAD 2>/dev/null || echo 0)"
printf '{"commit":"%s","commitCount":%s}\n' "${COMMIT}" "${COMMIT_COUNT}" > out/build-info.json

echo "▸ Packaging app (.app)…"
npx electron-builder --dir

# electron-builder writes to dist/mac, dist/mac-arm64, or dist/mac-universal
APP_PATH="$(find dist -maxdepth 2 -name "${APP_NAME}.app" -type d 2>/dev/null | head -1)"
if [[ -z "${APP_PATH}" ]]; then
  echo "✗ Could not find built ${APP_NAME}.app under dist/" >&2
  exit 1
fi
echo "▸ Built: ${APP_PATH}"

echo "▸ Quitting running instance (if any)…"
osascript -e "quit app \"${APP_NAME}\"" 2>/dev/null || true
if ! wait_until_quit; then
  echo "✗ Nothing was replaced: ${DEST} is as it was. Quit ${APP_NAME} yourself, then deploy again." >&2
  exit 1
fi

echo "▸ Replacing ${DEST}…"
rm -rf "${DEST}"
cp -R "${APP_PATH}" "${DEST}"

# Both copies declare the crafterm:// links. Only the installed one may get them.
echo "▸ Registering ${DEST} for crafterm:// links…"
"${LSREGISTER}" -f "${DEST}" || true
"${LSREGISTER}" -u "${PWD}/${APP_PATH}" || true

echo "▸ Launching ${APP_NAME}…"
open "${DEST}"

echo "✓ Deployed ${APP_NAME} to /Applications"
