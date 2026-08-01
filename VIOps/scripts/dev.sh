#!/usr/bin/env bash
# Strict-sequential dev bootstrap.
#
# Boots services one at a time, with a readiness probe between each so the
# next tier doesn't start until its dependency is provably up:
#
#   1. Redis        — `pnpm db:up` blocks until Docker healthcheck passes
#   2. Worker       — wait for "Worker started: listening on …" log line
#                     (proves BullMQ has connected and is consuming queues)
#   3. API          — wait for /api/v1/health to 200
#   4. Web          — last, no downstream dependents to wait for
#
# This is slower than turbo --parallel by ~10 seconds, but eliminates the
# race conditions that cause:
#   - the worker silently failing to consume because BullMQ raced Redis
#   - the web rendering before the API is reachable
#   - hung-mid-startup states the user has to Ctrl-C and retry
#
# Output is prefixed `[worker]`/`[api]`/`[web]` and tee'd to log files
# under .scandrix-workspace/dev-logs/ so you can grep history without
# scrollback gymnastics.
#
# Ctrl-C in the foreground kills every background child cleanly via the
# trap below.
set -eu

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${REPO_ROOT}/.scandrix-workspace/dev-logs"
mkdir -p "$LOG_DIR"

# ----- shared helpers -----

PIDS=()
TAIL_PIDS=()

kill_descendants() {
  local target_pid="$1"
  local children
  children=$(pgrep -P "$target_pid" 2>/dev/null || true)
  for child in $children; do
    kill_descendants "$child"
  done
  kill -TERM "$target_pid" 2>/dev/null || true
}

cleanup() {
  echo ""
  echo "→ Shutting down services…"
  # Terminate tail processes
  for pid in "${TAIL_PIDS[@]:-}"; do
    [[ -n "$pid" ]] || continue
    kill -TERM "$pid" 2>/dev/null || true
  done
  # Terminate all child processes recursively
  for pid in "${PIDS[@]:-}"; do
    [[ -n "$pid" ]] || continue
    kill_descendants "$pid"
  done
  wait 2>/dev/null || true
  echo "  done."
}
trap cleanup EXIT INT TERM

# Run a command, prefix its output, tee to a log file.
run_bg() {
  local name="$1"; shift
  local logfile="${LOG_DIR}/${name}.log"
  : > "$logfile"   # truncate

  # Run the command directly, so $! is the exact PID of the child.
  "$@" > "$logfile" 2>&1 &
  PIDS+=("$!")

  # Stream the logfile in background with prefixing.
  tail -f "$logfile" 2>/dev/null | sed -u -e "s/^/[${name}] /" &
  TAIL_PIDS+=("$!")
}

# Poll a log file for a known-ready string.
wait_for_log() {
  local name="$1"
  local pattern="$2"
  local timeout="${3:-60}"
  local logfile="${LOG_DIR}/${name}.log"
  local i=0
  while (( i < timeout )); do
    if grep -q -- "$pattern" "$logfile" 2>/dev/null; then
      echo "  ✓ ${name} ready"
      return 0
    fi
    sleep 1
    (( i++ ))
  done
  echo "  ✗ ${name} did not log \"${pattern}\" within ${timeout}s — see ${logfile}"
  return 1
}

# Poll an HTTP endpoint for a 2xx.
wait_for_url() {
  local name="$1"
  local url="$2"
  local timeout="${3:-60}"
  local i=0
  while (( i < timeout )); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "  ✓ ${name} healthy at ${url}"
      return 0
    fi
    sleep 1
    (( i++ ))
  done
  echo "  ✗ ${name} did not respond at ${url} within ${timeout}s"
  return 1
}

# ----- pipeline -----

echo "→ 1/4 — Bringing up Redis"
bash "${REPO_ROOT}/scripts/db-up.sh"

echo ""
echo "→ 2/4 — Starting worker (will wait for BullMQ to attach)…"
run_bg worker pnpm --filter @scandrix/worker dev
wait_for_log worker "Worker started: listening on" 90

echo ""
echo "→ 3/4 — Starting API…"
run_bg api pnpm --filter @scandrix/api dev
wait_for_url api "http://localhost:4000/api/v1/health" 90

echo ""
echo "→ 4/4 — Starting web…"
# Bypass web's own wait-on (it'd be a no-op since we already proved API
# health above) and run next dev directly so startup is snappy.
run_bg web pnpm --filter @scandrix/web exec next dev -p 3000

echo ""
echo "─────────────────────────────────────────────"
echo "✓ All services up. Open http://localhost:3000"
echo "  Logs: ${LOG_DIR}/{worker,api,web}.log"
echo "  Ctrl-C to shut everything down cleanly."
echo "─────────────────────────────────────────────"
echo ""

# Block until any child exits or the user hits Ctrl-C.
wait
