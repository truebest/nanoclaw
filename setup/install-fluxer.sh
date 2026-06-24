#!/usr/bin/env bash
#
# Install the Fluxer adapter from the /add-fluxer skill resources.
# This script is idempotent and does not read, require, or persist secrets.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

SKILL_DIR="$PROJECT_ROOT/.claude/skills/add-fluxer"
RESOURCE_DIR="$SKILL_DIR/resources"
ADAPTER_SRC="$RESOURCE_DIR/fluxer.ts"
TEST_SRC="$RESOURCE_DIR/fluxer-registration.test.ts"
ADAPTER_DST="$PROJECT_ROOT/src/channels/fluxer.ts"
TEST_DST="$PROJECT_ROOT/src/channels/fluxer-registration.test.ts"
INDEX_FILE="$PROJECT_ROOT/src/channels/index.ts"

echo "=== NANOCLAW SETUP: INSTALL_FLUXER ==="

if [ ! -f "$ADAPTER_SRC" ]; then
  echo "STATUS: failed"
  echo "ERROR: missing $ADAPTER_SRC"
  echo "=== END ==="
  exit 1
fi
if [ ! -f "$TEST_SRC" ]; then
  echo "STATUS: failed"
  echo "ERROR: missing $TEST_SRC"
  echo "=== END ==="
  exit 1
fi

echo "STEP: copy-resources"
cp "$ADAPTER_SRC" "$ADAPTER_DST"
cp "$TEST_SRC" "$TEST_DST"

echo "STEP: register-import"
if ! grep -q "^import './fluxer.js';" "$INDEX_FILE"; then
  printf "import './fluxer.js';\n" >> "$INDEX_FILE"
fi

if [ "${NANOCLAW_INSTALL_FLUXER_SKIP_VALIDATE:-}" = "1" ] || [ "${NANOCLAW_INSTALL_FLUXER_SKIP_BUILD:-}" = "1" ]; then
  echo "STEP: validate-skipped"
  echo "STATUS: installed"
  echo "=== END ==="
  exit 0
fi

echo "STEP: pnpm-build"
pnpm run build

echo "STEP: registration-test"
pnpm exec vitest run src/channels/fluxer-registration.test.ts

echo "STATUS: installed"
echo "=== END ==="
