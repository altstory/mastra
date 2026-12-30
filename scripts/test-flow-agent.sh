#!/usr/bin/env bash
set -Eeuo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${ALTFLOW_TURBO_BIN:-}" && -x "$root/node_modules/.bin/turbo" && $("$root/node_modules/.bin/turbo" --version) == 2.11.10 ]]; then
  export ALTFLOW_TURBO_BIN="$root/node_modules/.bin/turbo"
fi
node --test --test-concurrency=1 "$root/scripts/flow-build-inputs.test.mjs" "$root/scripts/flow-registry.test.mjs"
