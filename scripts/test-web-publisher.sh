#!/usr/bin/env bash
# Exercise exactly the publisher from the workflow with no network, credentials or real releases.
set -euo pipefail
unset GH_TOKEN GITHUB_TOKEN
export GITHUB_SHA=1111111111111111111111111111111111111111 GITHUB_REPOSITORY=fixture/test
sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT
sed -n '/^      - name: Publish public web assets/,$p' .github/workflows/ci.yml |
  sed -n '/^        run: |/,$p' | sed '1d;s/^          //;s/\r$//' > "$sandbox/publish.sh"
bash -n "$sandbox/publish.sh"
cd "$sandbox"
mkdir release
(
  cd release
  printf 'verified bytes\n' > web.tar.gz
  sha256sum web.tar.gz > SHA256SUMS
)
sleep() { :; }
gh() {
  local count
  count=$(wc -l < attempts)
  case "$1 $2" in
    "api repos/fixture/test/commits/main")
      if [[ "$scenario" == superseded && "$count" -gt 0 ]]; then
        echo 2222222222222222222222222222222222222222
      else
        echo "$GITHUB_SHA"
      fi ;;
    "api --paginate")
      [[ "$3" == 'repos/fixture/test/releases?per_page=100' && "$4" == --jq ]] || return 1
      if [[ "$scenario" == unavailable ]]; then return 1; fi
      if [[ "$scenario" == mismatch ]]; then
        echo "not a matching release"
      elif [[ "$scenario" == existing || "$scenario" == wrongtag || -f published ]]; then
        printf '%s\tfalse\ttrue\t2\tsha256:%s\tsha256:%s\n' "$GITHUB_SHA" \
          "$(sha256sum web.tar.gz | cut -d' ' -f1)" "$(sha256sum web-SHA256SUMS | cut -d' ' -f1)"
      fi ;;
    "api repos/fixture/test/git/ref/tags/build-$GITHUB_SHA")
      if [[ "$scenario" == wrongtag ]]; then echo wrong; else echo "$GITHUB_SHA"; fi ;;
    "api repos/fixture/test/git/matching-refs/tags/build-$GITHUB_SHA")
      if [[ "$scenario" == preexisting ]]; then echo wrong; fi ;;
    "release create")
      echo attempt >> attempts
      [[ "$3" == "build-$GITHUB_SHA" && "$4" == web.tar.gz && "$5" == web-SHA256SUMS ]] || return 1
      if [[ "$scenario" == unavailable || "$scenario" == permanent || "$scenario" == superseded ||
        ( "$scenario" == transient && "$count" -eq 0 ) ]]; then return 1; fi
      touch published
      if [[ "$scenario" == lost ]]; then return 1; fi ;;
    *) echo "Unexpected GitHub CLI invocation" >&2; return 1 ;;
  esac
}
export -f gh sleep
exercise() {
  export scenario="$1"
  : > release/attempts
  rm -f release/published
  local result=success
  bash publish.sh > output 2>&1 || result=failure
  if [[ "$result" != "$2" || "$(wc -l < release/attempts)" -ne "$3" ]]; then
    cat output >&2
    echo "Failed publisher scenario $scenario" >&2
    exit 1
  fi
}
exercise clean success 1
exercise transient success 2
exercise lost success 1
exercise existing success 0
exercise wrongtag failure 0
exercise preexisting failure 0
exercise mismatch failure 0
exercise superseded success 1
exercise unavailable failure 0
exercise permanent failure 3
echo tampered >> release/web.tar.gz
exercise checksum failure 0
echo 'Publisher recovery and integrity checks passed.'
