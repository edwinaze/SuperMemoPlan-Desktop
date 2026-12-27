#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ "$(uname -s)" != Darwin ]; then
  echo "Run this script on macOS." >&2
  exit 1
fi
xcode-select -p >/dev/null
for tool in node pnpm cargo rustc; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
pnpm install --frozen-lockfile
pnpm build:mac
open src-tauri/target/release/bundle
