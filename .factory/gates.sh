#!/usr/bin/env bash
# gates.sh - deterministic quality gate verdict for eno314/carvo-web.
#
# Usage:
#   ./.factory/gates.sh fast   # viewer typecheck + site zero-JS / placeholder lint
#   ./.factory/gates.sh full   # + viewer build + assemble-dist.mjs (+ optional test)
#   ./.factory/gates.sh deep   # + 8-page JP/EN static architecture check + npm audit
#
# Exit codes:
#   0 = all required gates GREEN
#   1 = at least one gate RED
#   2 = invalid level or a required gate could not run (MISCONFIGURED)

set -uo pipefail

LEVEL="${1:-full}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 2

case "$LEVEL" in
  fast|full|deep) ;;
  *)
    echo "error: gate level must be fast, full, or deep (got: $LEVEL)" >&2
    printf 'FACTORY_GATES: level=%s status=MISCONFIGURED passed=0 failed=0 failing=none skipped=none misconfigured=invalid-level\n' "$LEVEL"
    exit 2
    ;;
esac

REQUIRED_FAST="types lint"
REQUIRED_FULL="types lint build"
REQUIRED_DEEP="types lint build architecture audit"
if [ -f .factory/gates.conf ]; then
  # shellcheck disable=SC1091
  source .factory/gates.conf
fi

case "$LEVEL" in
  fast) REQUIRED="$REQUIRED_FAST" ;;
  full) REQUIRED="$REQUIRED_FULL" ;;
  deep) REQUIRED="$REQUIRED_DEEP" ;;
esac

for gate in $REQUIRED; do
  case "$gate" in
    types|lint|test|build|audit|mutation|architecture) ;;
    *)
      echo "error: unknown required gate in .factory/gates.conf: $gate" >&2
      printf 'FACTORY_GATES: level=%s status=MISCONFIGURED passed=0 failed=0 failing=none skipped=none misconfigured=unknown-required-gate:%s\n' "$LEVEL" "$gate"
      exit 2
      ;;
  esac
done

PASSED=0
FAILED=0
FAILING=""
SKIPPED=""
MISCONFIGURED=""

c_red()   { printf '\033[31m%s\033[0m\n' "$1"; }
c_green() { printf '\033[32m%s\033[0m\n' "$1"; }
c_dim()   { printf '\033[2m%s\033[0m\n' "$1"; }

run() {
  local name="$1"; shift
  printf '\n=== gate: %s ===\n' "$name"
  if "$@"; then
    c_green "PASS  $name"
    PASSED=$((PASSED + 1))
  else
    c_red   "FAIL  $name"
    FAILED=$((FAILED + 1))
    FAILING="${FAILING}${FAILING:+,}${name}"
  fi
}

skip() {
  c_dim "SKIP  $1 ($2)"
  SKIPPED="${SKIPPED}${SKIPPED:+,}$1"
  case " $REQUIRED " in
    *" $1 "*) MISCONFIGURED="${MISCONFIGURED}${MISCONFIGURED:+,}$1" ;;
  esac
}

check_site_lint() {
  local bad=0
  if grep -rniE '<script\b' site/ --include='*.html'; then
    c_red "site/ static HTML must remain zero-JS (<script> tag detected)"
    bad=1
  fi
  if grep -rniE 'data-placeholder=' site/ --include='*.html'; then
    c_red "site/ static HTML contains unresolved data-placeholder attributes"
    bad=1
  fi
  return "$bad"
}

check_site_architecture() {
  local missing=0
  local required_pages=(
    "site/index.html"
    "site/privacy/index.html"
    "site/terms/index.html"
    "site/support/index.html"
    "site/en/index.html"
    "site/en/privacy/index.html"
    "site/en/terms/index.html"
    "site/en/support/index.html"
  )
  for p in "${required_pages[@]}"; do
    if [ ! -f "$p" ]; then
      c_red "missing required static page: $p"
      missing=1
    fi
  done
  if grep -rniE '<script\b' site/ --include='*.html'; then
    c_red "site/ static HTML must remain zero-JS (<script> tag detected)"
    missing=1
  fi
  return "$missing"
}

viewer_has_script() {
  node -e "process.exit(require('./viewer/package.json').scripts?.['$1'] ? 0 : 1)" 2>/dev/null
}

printf 'carvo-web gates | level=%s\n' "$LEVEL"

# TIER 1 - fast
if [ ! -d viewer/node_modules ]; then
  skip types "viewer/node_modules missing (run npm ci in viewer/)"
else
  run types npm --prefix viewer run --silent typecheck
fi
run lint check_site_lint

# TIER 2 - full
if [ "$LEVEL" = "full" ] || [ "$LEVEL" = "deep" ]; then
  if [ ! -d viewer/node_modules ]; then
    skip build "viewer/node_modules missing (run npm ci in viewer/)"
  else
    run build bash -c 'npm --prefix viewer run build && node scripts/assemble-dist.mjs'
  fi

  if viewer_has_script test; then
    if [ ! -d viewer/node_modules ]; then
      skip test "viewer/node_modules missing (run npm ci in viewer/)"
    else
      run test npm --prefix viewer run --silent test
    fi
  else
    skip test "no viewer test script yet"
  fi
fi

# TIER 3 - deep
if [ "$LEVEL" = "deep" ]; then
  run architecture check_site_architecture
  if [ ! -d viewer/node_modules ]; then
    skip audit "viewer/node_modules missing (run npm ci in viewer/)"
  else
    run audit npm --prefix viewer audit --audit-level=high
  fi
fi

STATUS="GREEN"
EXIT_STATUS=0
if [ -n "$MISCONFIGURED" ]; then
  STATUS="MISCONFIGURED"
  EXIT_STATUS=2
elif [ "$FAILED" -gt 0 ]; then
  STATUS="RED"
  EXIT_STATUS=1
fi

printf '\n---------------------------------------------\n'
[ -n "$SKIPPED" ] && c_dim "skipped: $SKIPPED"
case "$STATUS" in
  GREEN) c_green "GATES GREEN ($PASSED passed)" ;;
  RED) c_red "GATES RED ($FAILED failed: $FAILING)" ;;
  MISCONFIGURED) c_red "GATES MISCONFIGURED (required gates skipped: $MISCONFIGURED)" ;;
esac

printf 'FACTORY_GATES: level=%s status=%s passed=%d failed=%d failing=%s skipped=%s misconfigured=%s\n' \
  "$LEVEL" "$STATUS" "$PASSED" "$FAILED" "${FAILING:-none}" "${SKIPPED:-none}" "${MISCONFIGURED:-none}"

exit "$EXIT_STATUS"
