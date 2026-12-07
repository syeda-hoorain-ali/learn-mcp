#!/usr/bin/env bash
# A quick check that a deploy is up and is the server we meant:
#   1. /mcp without a token is refused with 401 (the auth check is on);
#   2. the protected-resource metadata names this server's own /mcp, so tokens
#      for another environment can't be used here.
#
#   bash scripts/smoke.sh https://learn-mcp-step-18-staging.syeda-hoorain-ali8.workers.dev
set -euo pipefail

server="${1:?Give the base URL of the server}"
failed=0

status=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$server/mcp" \
  -H "content-type: application/json" -d '{}')
if [ "$status" = "401" ]; then echo "pass  /mcp without a token is refused (401)"
else echo "FAIL  /mcp without a token returned $status, not 401"; failed=1; fi

metadata=$(curl -s "$server/.well-known/oauth-protected-resource")
if echo "$metadata" | grep -q "\"resource\":\"$server/mcp\""; then echo "pass  the metadata names $server/mcp"
else echo "FAIL  the metadata doesn't name $server/mcp"; failed=1; fi

if [ "$failed" = 1 ]; then echo "Smoke test FAILED."; exit 1; fi
echo "Smoke test passed."
