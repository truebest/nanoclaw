#!/usr/bin/env bash
#
# Install the Fluxer adapter, persist Fluxer env to .env + data/env/env,
# and restart the local NanoClaw service. Non-interactive: credentials come
# in via env vars.
#
# Emits exactly one status block on stdout (ADD_FLUXER) at the end. Progress
# messages go to stderr for setup:auto raw-log capture.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

emit_status() {
  local status=$1 error=${2:-}
  local already=${ADAPTER_ALREADY_INSTALLED:-false}
  echo "=== NANOCLAW SETUP: ADD_FLUXER ==="
  echo "STATUS: ${status}"
  echo "ADAPTER_SOURCE: skill-resources"
  echo "ADAPTER_ALREADY_INSTALLED: ${already}"
  [ -n "$error" ] && echo "ERROR: ${error}"
  echo "=== END ==="
}

log() { echo "[add-fluxer] $*" >&2; }

need_install() {
  [ ! -f src/channels/fluxer.ts ] && return 0
  [ ! -f src/channels/fluxer-registration.test.ts ] && return 0
  ! grep -q "^import './fluxer.js';" src/channels/index.ts 2>/dev/null && return 0
  return 1
}

ADAPTER_ALREADY_INSTALLED=true
if need_install; then
  ADAPTER_ALREADY_INSTALLED=false
fi

if [ -z "${FLUXER_BASE_URL:-}" ]; then
  emit_status failed "FLUXER_BASE_URL env var not set"
  exit 1
fi
if [ -z "${FLUXER_BOT_TOKEN:-}" ]; then
  emit_status failed "FLUXER_BOT_TOKEN env var not set"
  exit 1
fi

log "Installing Fluxer adapter from skill resources..."
bash "$PROJECT_ROOT/setup/install-fluxer.sh" >&2 2>/dev/null || {
  emit_status failed "setup/install-fluxer.sh failed"
  exit 1
}

touch .env
upsert_env() {
  local key=$1 value=$2
  if grep -q "^${key}=" .env; then
    awk -v k="$key" -v v="$value" \
        'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' \
      .env > .env.tmp && mv .env.tmp .env
  else
    echo "${key}=${value}" >> .env
  fi
}

upsert_env_if_set() {
  local key=$1 value=${2:-}
  [ -n "$value" ] || return 0
  upsert_env "$key" "$value"
}

upsert_env FLUXER_BASE_URL "$FLUXER_BASE_URL"
upsert_env FLUXER_BOT_TOKEN "$FLUXER_BOT_TOKEN"
upsert_env_if_set FLUXER_APPLICATION_ID "${FLUXER_APPLICATION_ID:-}"
upsert_env_if_set FLUXER_BOT_USER_ID "${FLUXER_BOT_USER_ID:-}"
upsert_env_if_set FLUXER_INSTANCE_ID "${FLUXER_INSTANCE_ID:-}"
upsert_env_if_set NANOCLAW_MANAGED_AGENT_GROUP_ID "${NANOCLAW_MANAGED_AGENT_GROUP_ID:-}"
upsert_env_if_set FLUXER_DEFAULT_CHANNEL_ID "${FLUXER_DEFAULT_CHANNEL_ID:-}"
upsert_env_if_set FLUXER_DEFAULT_CHANNEL_NAME "${FLUXER_DEFAULT_CHANNEL_NAME:-}"

mkdir -p data/env
cp .env data/env/env

log "Restarting service so the Fluxer adapter picks up the credentials..."
# shellcheck source=setup/lib/install-slug.sh
source "$PROJECT_ROOT/setup/lib/install-slug.sh"
case "$(uname -s)" in
  Darwin)
    launchctl kickstart -k "gui/$(id -u)/$(launchd_label)" >&2 2>/dev/null || true
    ;;
  Linux)
    systemctl --user restart "$(systemd_unit)" >&2 2>/dev/null \
      || sudo systemctl restart "$(systemd_unit)" >&2 2>/dev/null \
      || true
    ;;
esac

sleep 3

emit_status success
