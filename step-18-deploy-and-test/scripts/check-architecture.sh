#!/bin/sh
# Enforces ARCHITECTURE.md by delegating to check-architecture.mjs.
# Fails closed if a required folder is missing or a search fails.
# Cannot catch semantic mistakes (missing WHERE clauses, stale authority);
# see ARCHITECTURE.md and the cross-tenant / security test suites.
set -eu
cd "$(dirname "$0")/.."
for dir in src widgets test evals scripts db/migrations; do
  if [ ! -d "$dir" ]; then
    echo "FAIL [required-folder] missing $dir" >&2
    exit 1
  fi
done
node scripts/check-architecture.mjs
