#!/usr/bin/env bash
# Checks the boundaries in ARCHITECTURE.md. Run from anywhere:
#   bash scripts/check-architecture.sh
#
# For each rule it searches src/ for the forbidden thing and fails, naming the
# rule, file and line, when it is found outside the files the rule allows.
# It fails, not passes, if src/ or a folder it needs is missing, or a search errors.
#
# What it CANNOT catch: it searches text only. A key or secret built in an unusual
# way (pieces joined in a variable) passes. It does not look at scripts/ or test/.
# It does not prove a rule is right, and it does not check that tools are handed a
# query function, only that they don't import the driver or the database module.
set -u
cd "$(dirname "$0")/.." || { echo "FAIL: cannot enter the step folder"; exit 2; }

for dir in src src/tools src/widgets src/skills src/pages src/tenancy; do
  [ -d "$dir" ] || { echo "FAIL: folder $dir is missing, so no rule can be checked"; exit 2; }
done

failed=0

# check "<rule>" "<regex>" "<allowed files regex, or ->" "<harmless line regex, or ->" <paths...>
# A hit is a violation unless its file is allowed, its line is harmless (a
# type-only import, or a call that already uses the helper), or it is a comment.
check() {
  local rule="$1" pattern="$2" allowed="$3" harmless="$4"
  shift 4
  local hits status
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' -e "$pattern" "$@" 2>&1)
  status=$?
  if [ "$status" -gt 1 ]; then echo "FAIL: the search for rule $rule failed: $hits"; exit 2; fi
  [ "$status" -eq 1 ] && return 0
  [ "$allowed" != "-" ] && hits=$(printf '%s\n' "$hits" | grep -vE "^($allowed):" || true)
  [ "$harmless" != "-" ] && hits=$(printf '%s\n' "$hits" | grep -vE "$harmless" || true)
  hits=$(printf '%s\n' "$hits" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' || true)
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits" | while IFS= read -r line; do echo "BROKEN RULE $rule -> $line"; done
    failed=1
  fi
}

check "1 (only src/db.ts opens a transaction or sets the tenant)" \
  "[\"'\`]BEGIN[\"'\`]|set_config\\(" "src/db\\.ts" - src

check "2a (only src/db.ts imports the Postgres driver)" \
  "from [\"']pg[\"']|require\\([\"']pg[\"']\\)" "src/db\\.ts" - src

check "2b (tools, widgets, skills and pages never import the database module)" \
  "from [\"'](\\./|(\\.\\./)+)db[\"']" "-" ":[[:space:]]*import type " \
  src/tools src/widgets src/skills src/pages

check "3a (no hand-written org: key outside the tenant helpers)" \
  "[\"'\`]org:" "src/tenancy/names\\.ts" - src

check "3b (Durable Object names come from tenantObjectName)" \
  "(getByName|idFromName)\\(" "-" "tenantObjectName" src

check "4 (no tool input has a company or user id field)" \
  "\\b(orgId|userId|org_id|user_id)\\??[[:space:]]*:[[:space:]]*z\\." "-" - src/tools

check "5 (only three files read a secret from env)" \
  "env\\.[A-Z_]*SECRET" "src/auth/index\\.ts|src/server\\.ts|src/billing/stripe\\.ts" - src

if [ "$failed" -ne 0 ]; then
  echo "Architecture check FAILED."
  exit 1
fi
echo "Architecture check passed: 5 rules, no crossings."
