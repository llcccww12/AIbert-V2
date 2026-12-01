#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
export PATH="$HOME/.local/share/cindy-dev/toolchain-22.22.3-11.28.9/node/bin:$PATH"
export VITE_ALBERT_DEV=1
export AIBERT_DESKTOP_ISOLATED_RELEASE=1
export AIBERT_UPDATE_BASE_URL="${AIBERT_UPDATE_BASE_URL:-http://127.0.0.1:15183/api/public/v1/desktop-releases}"
unset XDT_USER_DATA_DIR
pnpm restart:desktop:remote --region=global --isolated=aibert-mvp --isolated-auth --passive
