#!/bin/sh
# aibert-managed: codex-path launcher v1
exec "$(dirname -- "$0")/../bin/codex" "$@"
