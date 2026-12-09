#!/usr/bin/env bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/../.." && pwd)"
platform="$root/aibert-platform/AIbertCode/aibertai"
state="$(node "$root/scripts/aibert-dev/state-dir.mjs")"

mkdir -p "$state/bin" "$state/rustfs" "$state/runtime" "$state/desktop-releases" "$state/plugin-market"
chmod 700 "$state"
: "${AIBERT_DEV_RUSTFS:=$(command -v rustfs || printf '%s' "$state/bin/rustfs")}"
: "${AIBERT_DEV_MIGRATE:=$(command -v migrate || printf '%s' "$state/bin/migrate")}"
if [[ ! -f "$state/secrets" ]]; then
  {
    printf 'pg_role=%s\n' aibert_dev
    printf 'pg_password=%s\n' "$(openssl rand -hex 20)"
    printf 's3_access_key=%s\n' aibert-dev
    printf 's3_secret=%s\n' "$(openssl rand -hex 24)"
    printf 'admin_password=Cd8_%s\n' "$(openssl rand -hex 15)"
  } > "$state/secrets"
fi
source "$state/secrets"
# Older isolated databases already contain a role under the previous name.
: "${pg_role:=cindy_aibert}"
# Both services must use the key already configured for the isolated store.
if [[ "$pg_role" == cindy_aibert ]]; then
  : "${s3_access_key:=aibert-aibert-dev}"
else
  : "${s3_access_key:=aibert-dev}"
fi
if [[ ! -s "$state/shared-relay-key" ]]; then
  openssl rand -hex 32 > "$state/shared-relay-key"
fi
shared_relay_key="$(cat "$state/shared-relay-key")"

if [[ ! -f "$state/postgres/PG_VERSION" ]]; then
  printf '%s\n' "$pg_password" | initdb -D "$state/postgres" -U "$pg_role" -A scram-sha-256 --pwfile=/dev/stdin >/dev/null
fi
if ! pg_ctl -D "$state/postgres" status >/dev/null; then
  pg_ctl -D "$state/postgres" -l "$state/postgres.log" \
    -o "-h 127.0.0.1 -p 55483 -k $state" -w start
fi
export PGPASSWORD="$pg_password"
if ! psql -h 127.0.0.1 -p 55483 -U "$pg_role" -d postgres -tAc "select 1 from pg_database where datname='$pg_role'" | grep -qx 1; then
  createdb -h 127.0.0.1 -p 55483 -U "$pg_role" "$pg_role"
fi

origin=http://aibert.localhost:15183
database="postgres://$pg_role:$pg_password@127.0.0.1:55483/$pg_role?sslmode=disable"
"$AIBERT_DEV_MIGRATE" -path "$platform/backend/migrations" -database "$database" up

start() {
  local name="$1"
  shift
  if [[ -f "$state/$name.pid" ]] && kill -0 "$(cat "$state/$name.pid")" 2>/dev/null; then
    return
  fi
  nohup "$@" </dev/null >> "$state/$name.log" 2>&1 &
  printf '%s\n' "$!" > "$state/$name.pid"
}
wait_http() {
  for _ in {1..50}; do
    if curl -fsS --max-time 2 "$1" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  printf 'Service unavailable at %s. See %s/*.log\n' "$1" "$state" >&2
  return 1
}

start rustfs env RUSTFS_ACCESS_KEY="$s3_access_key" RUSTFS_SECRET_KEY="$s3_secret" \
  RUSTFS_CONSOLE_ENABLE=false "$AIBERT_DEV_RUSTFS" server --address 127.0.0.1:59083 \
  --console-address 127.0.0.1:59084 "$state/rustfs"
wait_http http://127.0.0.1:59083/health
go -C "$platform/backend" build -buildvcs=false -o "$state/bin/server" ./cmd/server
start backend env -i PATH="$PATH" AIBERTAI_DATABASE_URL="$database" AIBERTAI_HTTP_ADDR=127.0.0.1:18183 \
  AIBERTAI_SHARED_RELAY_URL=http://127.0.0.1:18483 AIBERTAI_SHARED_RELAY_KEY="$shared_relay_key" \
  AIBERTAI_PUBLIC_URL="$origin" AIBERTAI_RUNTIME_STATE_DIR="$state/runtime" \
  AIBERTAI_DESKTOP_RELEASE_DIR="$state/desktop-releases" \
  AIBERTAI_PLUGIN_MARKET_DIR="$state/plugin-market" \
  AIBERTAI_S3_ENDPOINT=http://127.0.0.1:59083 AIBERTAI_S3_FORCE_PATH_STYLE=true \
  AIBERTAI_S3_ACCESS_KEY="$s3_access_key" AIBERTAI_S3_SECRET_KEY="$s3_secret" \
  AIBERTAI_INITIAL_ADMIN_EMAIL=admin@aibert.test AIBERTAI_INITIAL_ADMIN_PASSWORD="$admin_password" \
  "$state/bin/server"
wait_http http://127.0.0.1:18183/readyz
start shared-relay env AIBERTAI_SHARED_RELAY_KEY="$shared_relay_key" node --import "$root/node_modules/tsx/dist/loader.mjs" "$root/scripts/aibert-dev/start-sharing-relay.mjs" "$state/shared-relay" http://127.0.0.1:18183 "$origin" 18483
wait_http http://127.0.0.1:18483/api/agent-net/info

cd "$platform/admin"
start admin env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" AIBERTAI_DEV_BACKEND_URL=http://127.0.0.1:18183 \
  pnpm exec vite --host 127.0.0.1 --port 15183 --strictPort
wait_http http://127.0.0.1:15183/.well-known/oauth-authorization-server
printf 'AIbert dashboard: %s/console\nIsolated state: %s\n' "$origin" "$state"
wait
