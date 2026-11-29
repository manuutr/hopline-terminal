#!/usr/bin/env bash
set -euo pipefail

# Ubuntu restricts the user namespaces Chromium needs for its renderer sandbox.
# Grant that permission to this checkout's Electron binary on the disposable runner.
"$(dirname "$0")/allow-electron-userns.sh" "$PWD/node_modules/electron/dist/electron"

exec xvfb-run --auto-servernum --server-args="-screen 0 1920x1080x24" npm run e2e -w @hopline/desktop
