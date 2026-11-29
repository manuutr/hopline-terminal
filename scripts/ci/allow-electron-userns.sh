#!/usr/bin/env bash
set -euo pipefail

# Ubuntu runners restrict the unprivileged user namespaces Chromium needs for its renderer sandbox.
# Grant them to one Electron binary (by absolute path) on the disposable runner, so it runs with the
# sandbox on: the e2e Electron, and the packaged app for the release smoke test.
bin=$(realpath "$1")
name=${2:-hopline-ci-electron}
if [[ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]] &&
   [[ $(< /proc/sys/kernel/apparmor_restrict_unprivileged_userns) == 1 ]]; then
  sudo apparmor_parser --replace <<PROFILE
abi <abi/4.0>,
include <tunables/global>
profile $name "$bin" flags=(unconfined) {
  userns,
}
PROFILE
fi
