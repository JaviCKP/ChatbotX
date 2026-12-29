#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
if [[ "${1:-}" == "--help" || "${1:-}" == "--list" || "${1:-}" == "--preflight" ]]; then
  exec node scripts/conversation-intelligence/e2e/run.mjs "$@"
fi
ci_memory_gb="${CI_E2E_MEMORY_GB:-4}"
if [[ ! "$ci_memory_gb" =~ ^([4-9]|1[0-2])$ ]]; then
  echo 'CI_E2E_MEMORY_GB must be an integer from 4 to 12.' >&2
  exit 2
fi
ci_builder_heap_mb=$((ci_memory_gb * 512))
if [[ "$ci_memory_gb" == 4 ]]; then
  ci_builder_heap_mb=1536
fi
mkdir -p test-results/conversation-intelligence
exec flock --nonblock test-results/conversation-intelligence/runner.lock \
  systemd-run --user --scope --quiet \
  -p "MemoryMax=${ci_memory_gb}G" -p MemorySwapMax=0 -p CPUQuota=200% \
  env CI_E2E_LIMITED=1 CI_E2E_MEMORY_GB="$ci_memory_gb" \
  CI_E2E_BUILDER_HEAP_MB="$ci_builder_heap_mb" NODE_OPTIONS=--max-old-space-size=3072 \
  node scripts/conversation-intelligence/e2e/run.mjs "$@"
