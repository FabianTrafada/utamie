#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE_DIR="$SCRIPT_DIR/utamie-codex@fabianperkasa.dev"
OUT_DIR="${1:-/tmp}"
OUT_DIR=$(CDPATH= cd -- "$OUT_DIR" && pwd)
ZIP_PATH="$OUT_DIR/utamie-codex@fabianperkasa.dev.shell-extension.zip"

gnome-extensions pack --force \
  --out-dir "$OUT_DIR" \
  --extra-source "$SCRIPT_DIR/../LICENSE" \
  --extra-source "$SOURCE_DIR/agent-alert.sh" \
  --extra-source "$SOURCE_DIR/alerts.js" \
  --extra-source "$SOURCE_DIR/attention.js" \
  --extra-source "$SOURCE_DIR/auth.js" \
  --extra-source "$SOURCE_DIR/chart.js" \
  --extra-source "$SOURCE_DIR/claude.js" \
  --extra-source "$SOURCE_DIR/client.js" \
  --extra-source "$SOURCE_DIR/codex-login.js" \
  --extra-source "$SOURCE_DIR/constants.js" \
  --extra-source "$SOURCE_DIR/count-tokens.js" \
  --extra-source "$SOURCE_DIR/glass.js" \
  --extra-source "$SOURCE_DIR/history.js" \
  --extra-source "$SOURCE_DIR/hooks.js" \
  --extra-source "$SOURCE_DIR/notices.js" \
  --extra-source "$SOURCE_DIR/opencode-plugin.js" \
  --extra-source "$SOURCE_DIR/pace.js" \
  --extra-source "$SOURCE_DIR/prices.js" \
  --extra-source "$SOURCE_DIR/spending.js" \
  --extra-source "$SOURCE_DIR/storage.js" \
  --extra-source "$SOURCE_DIR/tokens.js" \
  --extra-source "$SOURCE_DIR/transition.js" \
  --extra-source "$SOURCE_DIR/usage.js" \
  "$SOURCE_DIR"

(
  cd "$SOURCE_DIR"
  zip -q "$ZIP_PATH" icons/ChatGPT-Logo.svg icons/Claude-Logo.svg icons/Claude-Logo-Color.svg \
    sounds/asking.wav sounds/finished.wav
)
