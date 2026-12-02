#!/usr/bin/env bash
set -euo pipefail

AKSHARE_VENV="${AKSHARE_VENV:-/opt/render/project/src/.akshare}"
AKSHARE_VERSION="${AKSHARE_VERSION:-1.18.91}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to install akshare for live A-share data" >&2
  exit 1
fi

python3 -m venv "$AKSHARE_VENV"
"$AKSHARE_VENV/bin/python" -m pip install --disable-pip-version-check --no-cache-dir "akshare==$AKSHARE_VERSION"

pnpm install --frozen-lockfile
pnpm build:server
