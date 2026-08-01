#!/usr/bin/env bash
# Bring Redis up reliably — recovers from common Docker port-allocation races
# that `docker compose up -d --wait redis` can't handle on its own.
#
# Failure modes this script handles:
#   1. scandrix-redis already running + healthy → fast-path return, no-op
#   2. scandrix-redis exists but is stopped/exited → remove stale container,
#      restart fresh (the port-already-allocated case the user hits)
#   3. port 6379 is held by something OTHER than scandrix-redis (e.g. a host
#      Redis install) → surface a clear error instead of cryptic Docker
#      output that loops forever
#
# Called from `package.json: db:up` so every `pnpm dev:*` script runs it
# before turbo starts the apps.
set -eu

CONTAINER_NAME="scandrix-redis"

is_running_and_healthy() {
  # Returns 0 if container exists, is running, and reports healthy.
  local status
  status="$(docker inspect --format='{{.State.Status}}|{{.State.Health.Status}}' "$CONTAINER_NAME" 2>/dev/null || true)"
  [[ "$status" == "running|healthy" ]]
}

container_exists() {
  docker inspect "$CONTAINER_NAME" >/dev/null 2>&1
}

# Fast path: already up.
if is_running_and_healthy; then
  echo "✓ Redis already running and healthy."
  exit 0
fi

# Slow path: container is in some non-running state (exited / removed mid-start
# / created-but-not-started). Remove it so the port frees up and we can run a
# clean `compose up`.
if container_exists; then
  echo "Cleaning up stale ${CONTAINER_NAME} container..."
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
fi

# Try to bring it up. If the host port is STILL allocated after removing our
# container, something else is holding it. Give specific guidance for the
# common cases: another Docker container (another project's Redis), or a
# host-installed Redis (brew install redis).
HOST_PORT="${REDIS_HOST_PORT:-6379}"
if ! docker compose up -d --wait redis; then
  echo ""
  echo "✗ Could not start Redis on host port ${HOST_PORT}."
  echo ""

  # Case 1: another Docker container is bound to the port.
  CONFLICTING_CONTAINER="$(docker ps --filter "publish=${HOST_PORT}" --format '{{.Names}}' | grep -v "^${CONTAINER_NAME}$" | head -n1 || true)"
  if [[ -n "$CONFLICTING_CONTAINER" ]]; then
    echo "Another Docker container is already using port ${HOST_PORT}: \`${CONFLICTING_CONTAINER}\`."
    echo ""
    echo "Pick one of:"
    echo ""
    echo "  A) Stop that container while you work on Scandrix:"
    echo "       docker stop ${CONFLICTING_CONTAINER}"
    echo "     then re-run: pnpm db:up"
    echo ""
    echo "  B) Run Scandrix Redis on a different host port so both can coexist."
    echo "     Add these two lines to your .env at the repo root:"
    echo ""
    echo "       REDIS_HOST_PORT=6380"
    echo "       REDIS_URL=redis://localhost:6380"
    echo ""
    echo "     then: pnpm db:up"
    exit 1
  fi

  # Case 2: a host process (not Docker) is on the port.
  if lsof -nP -iTCP:${HOST_PORT} -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port ${HOST_PORT} is in use by a host process. Identify it with:"
    echo ""
    echo "  lsof -nP -iTCP:${HOST_PORT} -sTCP:LISTEN"
    echo ""
    echo "and stop it (e.g. \`brew services stop redis\`) before retrying."
    exit 1
  fi

  # Case 3: something else — surface the raw Docker error path.
  echo "Compose failed but port ${HOST_PORT} appears free — check the Docker daemon"
  echo "(\`docker ps\`) and try: pnpm db:down && pnpm db:up"
  exit 1
fi
