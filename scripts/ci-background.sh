#!/usr/bin/env bash
# Overlaps slow, independent CI setup (service image pulls, browser download) with the
# server build. `start` runs a command detached and records its log and exit status;
# `wait` blocks until it finishes, prints its log and fails with its exit status, so a
# failure is never hidden. Used only by .github/workflows/ci.yml.
set -euo pipefail
action="${1:?usage: ci-background.sh start <name> <command...> | wait <name> [timeout-seconds]}"
name="${2:?missing task name}"
[[ "$name" =~ ^[a-z][a-z0-9-]*$ ]] || { echo "invalid task name: $name" >&2; exit 2; }
dir="ci-background"
mkdir -p "$dir"
case "$action" in
  start)
    shift 2
    [[ $# -gt 0 ]] || { echo "missing command for $name" >&2; exit 2; }
    rm -f "$dir/$name.exit"
    nohup bash -c '"$@" > "$0.log" 2>&1; echo $? > "$0.exit"' "$dir/$name" "$@" > /dev/null 2>&1 &
    echo "Started $name in the background"
    ;;
  wait)
    limit="${3:-600}"
    for ((elapsed = 0; elapsed < limit; elapsed++)); do
      [[ -f "$dir/$name.exit" ]] && break
      sleep 1
    done
    [[ -f "$dir/$name.log" ]] && cat "$dir/$name.log"
    [[ -f "$dir/$name.exit" ]] || { echo "$name did not finish within ${limit}s" >&2; exit 1; }
    status="$(cat "$dir/$name.exit")"
    echo "$name finished with status $status"
    exit "$status"
    ;;
  *) echo "unknown action: $action" >&2; exit 2 ;;
esac
