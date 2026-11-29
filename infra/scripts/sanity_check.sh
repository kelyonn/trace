#!/usr/bin/env bash
# Smoke test against a running API. Accounts are on by default, so pass a credential:
#   API_KEY=...   the service key set in .env (acts as an admin), or
#   TRACE_TOKEN=  a session token (sign in, then copy "trace_session" from the browser's local storage)
# Or run the API with TRACE_AUTH=off for an open local instance.
set -euo pipefail

api_base="${API_BASE:-http://localhost:3000/api/v1}"
token="${TRACE_TOKEN:-${API_KEY:-}}"
auth=()
if [[ -n "$token" ]]; then auth=(-H "Authorization: Bearer $token"); fi

check() {
  local name="$1"; shift
  if "$@" >/dev/null; then echo "ok   $name"; else echo "FAIL $name"; exit 1; fi
}

check "auth config" curl -sf "$api_base/auth/config"
check "status"    curl -sf ${auth[@]+"${auth[@]}"} "$api_base/status"
check "sources"   curl -sf ${auth[@]+"${auth[@]}"} "$api_base/data-sources"
check "schema"    curl -sf ${auth[@]+"${auth[@]}"} "$api_base/schema"
check "model"     curl -sf ${auth[@]+"${auth[@]}"} "$api_base/model"
check "query"     curl -sf ${auth[@]+"${auth[@]}"} -X POST "$api_base/query" -H "Content-Type: application/json" -d '{"sql":"SELECT 1"}'

printf "Sanity checks passed.\n"
