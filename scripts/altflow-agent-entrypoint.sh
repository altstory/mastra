#!/bin/sh
set -eu

export ALTFLOW_RUNTIME_ROOT="${ALTFLOW_RUNTIME_ROOT:-/var/lib/altflow}"
mkdir -p "$ALTFLOW_RUNTIME_ROOT/src/mastra/public" "$ALTFLOW_RUNTIME_ROOT/data"

if [ -z "${ALTFLOW_DATABASE_URL:-}${ALTFLOW_CONTENT_DATABASE_URL:-}" ]; then
  node --import tsx scripts/rebuild-embeddings.mjs --prepare-deployment
  node --import tsx scripts/import-library.mjs
  node --import tsx scripts/publish-creator-skills.mjs
  rm -f "$ALTFLOW_RUNTIME_ROOT/data/content-version"
fi

if [ "${1:-}" = '--seed-only' ]; then
  exit 0
fi

exec node start-built.mjs --skip-build
