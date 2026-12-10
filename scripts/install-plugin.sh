#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/agy-ios"

echo "[agy-ios] Building Swift OCR, MCP App UI, and MCP Server..."
cd "${REPO_DIR}"
npm run build

mkdir -p "$(dirname "${PLUGIN_DIR}")"
if [ -L "${PLUGIN_DIR}" ]; then
  rm -f "${PLUGIN_DIR}"
elif [ -d "${PLUGIN_DIR}" ]; then
  echo "[agy-ios] Existing directory at ${PLUGIN_DIR} found; backing up to ${PLUGIN_DIR}.bak"
  mv "${PLUGIN_DIR}" "${PLUGIN_DIR}.bak.$(date +%s)"
fi

ln -s "${REPO_DIR}" "${PLUGIN_DIR}"
echo "[agy-ios] Linked ${PLUGIN_DIR} -> ${REPO_DIR}"
echo "[agy-ios] Done! Antigravity discovers ~/.gemini/config/plugins/agy-ios automatically."
