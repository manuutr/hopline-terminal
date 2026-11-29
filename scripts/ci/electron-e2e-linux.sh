#!/usr/bin/env bash
set -euo pipefail

# npm ci runs no install scripts (.npmrc), so the electron package downloads its binary the first
# time something asks for its path. Ask now, before the AppArmor profile needs the file to exist.
node -e "require('electron')" >&2
bin=$(node -p "require('electron')")

# Ubuntu restricts the user namespaces Chromium needs for its renderer sandbox.
# Grant that permission to this checkout's Electron binary on the disposable runner.
"$(dirname "$0")/allow-electron-userns.sh" "$bin"

exec xvfb-run --auto-servernum --server-args="-screen 0 1920x1080x24" npm run e2e -w @hopline/desktop
