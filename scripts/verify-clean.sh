#!/bin/sh
set -eu

# All application data is created under a fresh, unique Compose project.
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/dealflow-verify-XXXXXXXX")
project="dealflowverify$(basename "$tmp" | tr -cd '[:alnum:]' | tr '[:upper:]' '[:lower:]')"
cleanup() {
  if [ "${started:-0}" = 1 ]; then
    docker compose -p "$project" -f "$tmp/compose.yaml" -f "$tmp/compose.verify.yaml" down --volumes --remove-orphans || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT HUP INT TERM
if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ] ||
   [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ] ||
   [ -n "$(docker network ls -q --filter "label=com.docker.compose.project=$project")" ]; then
  echo "Refusing to use existing Compose project $project" >&2
  exit 1
fi
cd "$root"
tar -cf - Dockerfile .dockerignore .env.example compose.yaml package.json package-lock.json tsconfig.json tsconfig.build.json jest.config.cjs eslint.config.mjs src test scripts | (cd "$tmp" && tar -xf -)
cp "$tmp/.env.example" "$tmp/.env"
cat > "$tmp/compose.verify.yaml" <<'OVERRIDE'
services:
  postgres:
    ports: !reset []
  redis:
    ports: !reset []
  api:
    ports: !reset []
OVERRIDE
cd "$tmp"
started=1
docker compose -p "$project" -f compose.yaml -f compose.verify.yaml up --build --wait -d
docker compose -p "$project" -f compose.yaml -f compose.verify.yaml exec -T postgres psql -v ON_ERROR_STOP=1 -U dealflow -d dealflow < scripts/seed-foundation.sql
docker compose -p "$project" -f compose.yaml -f compose.verify.yaml exec -T api node scripts/verify-smoke.mjs
npm ci --prefer-offline
npm test
npm run test:integration
npm run lint
npm run build
printf '\nClean verification passed. Temporary services and their data will be removed.\n'
