#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

usage() {
  printf 'Usage: bash deploy/stack.sh init PUBLIC_URL ADMIN_EMAIL | up\n' >&2
  exit 2
}

case "${1:-}" in
  init)
    [[ $# == 3 ]] || usage
    url=${2%/}
    email=$3
    if [[ ! "$url" =~ ^https?://(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(:[0-9]+)?$ ||
          ! "$email" =~ ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+$ ]]; then
      usage
    fi
    if [[ -e .env || -L .env ]]; then
      printf 'deploy/.env already exists. Keep it and run up.\n' >&2
      exit 1
    fi
    admin_password=$(openssl rand -hex 24)
    database_password=$(openssl rand -hex 24)
    storage_secret=$(openssl rand -hex 24)
    umask 077
    set -o noclobber
    cat >.env <<CONFIG
PUBLIC_URL=$url
INITIAL_ADMIN_EMAIL=$email
INITIAL_ADMIN_PASSWORD=$admin_password
POSTGRES_PASSWORD=$database_password
S3_ACCESS_KEY=aibertai
S3_SECRET_KEY=$storage_secret
SHARED_RELAY_KEY=$(openssl rand -hex 32)
CONFIG
    printf 'Created deploy/.env. Read the initial administrator password from that file.\n'
    ;;
  up)
    [[ $# == 1 ]] || usage
    [[ -f .env ]] || usage
    if ! grep -q '^SHARED_RELAY_KEY=' .env; then
      (umask 077; printf '\nSHARED_RELAY_KEY=%s\n' "$(openssl rand -hex 32)" >>.env)
    fi
    # Bind-mounted input directories remain local to this deployment.
    (umask 077; mkdir -p data/design-cache data/releases/desktop data/plugin-market)
    compose=(docker compose --env-file .env -f compose.yaml)
    "${compose[@]}" config --quiet
    design_cache=$("${compose[@]}" config --environment | awk '/^DESIGN_PUBLIC_CACHE_DIR=/ { sub(/^[^=]*=/, ""); print }')
    if [[ -n "$design_cache" ]]; then
      python3 ../backend/tools/designcache/sync.py data/design-cache --verify
    fi
    "${compose[@]}" build admin backend sharing-relay
    "${compose[@]}" up -d --wait --wait-timeout 90 postgres object-storage
    "${compose[@]}" stop admin sharing-relay backend
    "${compose[@]}" run --rm migrate
    "${compose[@]}" run --rm --no-deps backend migrate-resource-bucket --if-default
    "${compose[@]}" up -d --wait --wait-timeout 180 backend sharing-relay admin
    ;;
  *) usage ;;
esac
