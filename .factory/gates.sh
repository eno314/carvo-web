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
    types|lint|test|build|architecture|audit) ;;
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
RAN_GATES=""

c_red()   { printf '\033[31m%s\033[0m\n' "$1"; }
c_green() { printf '\033[32m%s\033[0m\n' "$1"; }
c_dim()   { printf '\033[2m%s\033[0m\n' "$1"; }

add_misconfigured() {
  case ",$MISCONFIGURED," in
    *",$1,"*) ;;
    *) MISCONFIGURED="${MISCONFIGURED}${MISCONFIGURED:+,}$1" ;;
  esac
}

run() {
  local name="$1"; shift
  RAN_GATES="${RAN_GATES}${RAN_GATES:+ }${name}"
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
    *" $1 "*) add_misconfigured "$1" ;;
  esac
}

grep_forbidden_html() {
  local pattern="$1"
  local message="$2"
  local rc=0
  grep -rniE "$pattern" site/ --include='*.html' || rc=$?
  if [ "$rc" -eq 0 ]; then
    c_red "$message"
    return 1
  elif [ "$rc" -ne 1 ]; then
    c_red "grep failed (exit $rc) while inspecting site/ HTML"
    return 1
  fi
  return 0
}

check_site_lint() {
  if [ ! -d site ]; then
    c_red "missing site/ directory"
    return 1
  fi
  if [ -z "$(find site -type f -name '*.html' 2>/dev/null)" ]; then
    c_red "no HTML files found under site/"
    return 1
  fi
  local bad=0
  grep_forbidden_html '<script\b' "site/ static HTML must remain zero-JS (<script> tag detected)" || bad=1
  grep_forbidden_html 'data-placeholder=' "site/ static HTML contains unresolved data-placeholder attributes" || bad=1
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
  return "$missing"
}

viewer_has_script() {
  node -e "process.exit(require('./viewer/package.json').scripts?.[process.argv[1]] ? 0 : 1)" "$1" 2>/dev/null
}

run_npm_audit() {
  printf '\n=== gate: audit ===\n'
  local tmp_out rc=0
  tmp_out="$(mktemp "${TMPDIR:-/tmp}/carvo-web-audit.XXXXXX")"
  npm --prefix viewer audit --audit-level=high >"$tmp_out" 2>&1 || rc=$?
  cat "$tmp_out"
  if [ "$rc" -eq 0 ]; then
    rm -f "$tmp_out"
    RAN_GATES="${RAN_GATES}${RAN_GATES:+ }audit"
    c_green "PASS  audit"
    PASSED=$((PASSED + 1))
    return 0
  fi
  if grep -qiE 'ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_NONAME|request to https?://.* failed' "$tmp_out"; then
    rm -f "$tmp_out"
    skip audit "npm audit network unavailable"
    return 0
  fi
  rm -f "$tmp_out"
  RAN_GATES="${RAN_GATES}${RAN_GATES:+ }audit"
  c_red "FAIL  audit"
  FAILED=$((FAILED + 1))
  FAILING="${FAILING}${FAILING:+,}audit"
  return 0
}

NODE_OK=0
NPM_OK=0
command -v node >/dev/null 2>&1 && NODE_OK=1
command -v npm >/dev/null 2>&1 && NPM_OK=1

printf 'carvo-web gates | level=%s\n' "$LEVEL"

# TIER 1 - fast
if [ "$NPM_OK" -eq 0 ]; then
  skip types "npm not found in PATH"
elif [ ! -d viewer/node_modules ]; then
  skip types "viewer/node_modules missing (run npm ci in viewer/)"
else
  run types npm --prefix viewer run --silent typecheck
fi
run lint check_site_lint

# TIER 2 - full
if [ "$LEVEL" = "full" ] || [ "$LEVEL" = "deep" ]; then
  if [ "$NODE_OK" -eq 0 ] || [ "$NPM_OK" -eq 0 ]; then
    skip build "node or npm not found in PATH"
  elif [ ! -d viewer/node_modules ]; then
    skip build "viewer/node_modules missing (run npm ci in viewer/)"
  else
    run build bash -c 'npm --prefix viewer run build && node scripts/assemble-dist.mjs'
  fi

  if [ "$NODE_OK" -eq 0 ] || [ "$NPM_OK" -eq 0 ]; then
    skip test "node or npm not found in PATH"
  elif viewer_has_script test; then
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
  if [ "$NPM_OK" -eq 0 ]; then
    skip audit "npm not found in PATH"
  elif [ ! -d viewer/node_modules ]; then
    skip audit "viewer/node_modules missing (run npm ci in viewer/)"
  else
    run_npm_audit
  fi
fi

# Fail-closed: any required gate that neither ran nor was already marked misconfigured.
for gate in $REQUIRED; do
  case " $RAN_GATES " in
    *" $gate "*) continue ;;
  esac
  case ",$MISCONFIGURED," in
    *",$gate,"*) continue ;;
  esac
  c_red "MISSING required gate was not executed for level=$LEVEL: $gate"
  add_misconfigured "$gate"
done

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
  MISCONFIGURED) c_red "GATES MISCONFIGURED (required gates not satisfied: $MISCONFIGURED)" ;;
esac

printf 'FACTORY_GATES: level=%s status=%s passed=%d failed=%d failing=%s skipped=%s misconfigured=%s\n' \
  "$LEVEL" "$STATUS" "$PASSED" "$FAILED" "${FAILING:-none}" "${SKIPPED:-none}" "${MISCONFIGURED:-none}"

exit "$EXIT_STATUS"
