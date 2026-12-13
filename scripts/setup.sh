#!/usr/bin/env bash
# JARVIS setup for Linux/macOS. Run from the repository root: ./scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v node >/dev/null || { echo "Install Node.js 22+ first: https://nodejs.org"; exit 1; }
if ! command -v pnpm >/dev/null; then
  echo "Enabling pnpm via corepack..."
  corepack enable || npm install -g pnpm
fi
command -v docker >/dev/null || echo "Note: Docker not found. Install it for the dev database and sandboxed tools."

pnpm install
node scripts/setup.mjs
