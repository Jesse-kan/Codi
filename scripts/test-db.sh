#!/usr/bin/env bash
# Spins up a throwaway local Postgres 16, loads the auth stub, existing.sql, migrations,
# then runs every supabase/tests/*.test.sql. Exits non-zero on the first failure.
# Finally it proves the multi-shop rollback: run the rollback file, check the two functions are gone, load the
# migration again and re-run its test (supabase/tests/96_studio_multi_shop.test.sql).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
BASE="${TMPDIR:-/tmp}"
PGDIR="${BASE%/}/codi-pg"
DB=codi_test

# initdb/postgres refuse to run as root: run as a non-root user then.
RUN=()
if [ "$(id -u)" -eq 0 ]; then
  PGUSER_OS="${PGTEST_USER:-nobody}"
  chmod 755 "$ROOT" 2>/dev/null || true
  RUN=(runuser -u "$PGUSER_OS" --)
else
  PGUSER_OS="$(id -un)"
fi

stop() {
  if [ -f "$PGDIR/data/postmaster.pid" ]; then
    "${RUN[@]}" "$PGBIN/pg_ctl" -D "$PGDIR/data" -m immediate stop >/dev/null 2>&1 || true
  fi
  rm -rf "$PGDIR"
}
trap stop EXIT

stop  # fresh cluster every run
mkdir -p "$PGDIR"
chown "$PGUSER_OS" "$PGDIR" 2>/dev/null || true
chmod 755 "$PGDIR"

"${RUN[@]}" "$PGBIN/initdb" -D "$PGDIR/data" -U postgres --auth=trust -E UTF8 --locale=C >/dev/null
"${RUN[@]}" "$PGBIN/pg_ctl" -D "$PGDIR/data" -w -l "$PGDIR/log" \
  -o "-c listen_addresses='' -c unix_socket_directories='$PGDIR' -c fsync=off" start >/dev/null \
  || { cat "$PGDIR/log" >&2; exit 1; }

psql_run() { "${RUN[@]}" "$PGBIN/psql" -X -q -h "$PGDIR" -U postgres -v ON_ERROR_STOP=1 "$@"; }

psql_run -d postgres -c "create database $DB" >/dev/null

load() {
  echo "-- $1"
  # feed via stdin so the (possibly unreadable-by-nobody) path never matters
  psql_run -d "$DB" < "$1"
}

load "$ROOT/supabase/tests/auth_stub.sql"
load "$ROOT/supabase/schema/existing.sql"
shopt -s nullglob
for f in "$ROOT"/supabase/migrations/*.sql; do load "$f"; done
for f in "$ROOT"/supabase/tests/*.test.sql; do load "$f"; done
CONC_PSQL="${RUN[*]} $PGBIN/psql -X -q -h $PGDIR -U postgres -d $DB" \
  bash "$ROOT/supabase/tests/concurrency.sh"

# Multi-shop (GĐ3): roll back, reload the migration, the test must still pass.
MULTI_MIGRATION="$ROOT/supabase/migrations/20261218000100_studio_multi_shop.sql"
MULTI_ROLLBACK="$ROOT/docs/superpowers/plans/2026-12-18-studio-multi-shop-rollback.sql"
MULTI_TEST="$ROOT/supabase/tests/96_studio_multi_shop.test.sql"
[ -f "$MULTI_ROLLBACK" ] || { echo "missing rollback file: $MULTI_ROLLBACK" >&2; exit 1; }
load "$MULTI_ROLLBACK"
LEFT="$(psql_run -d "$DB" -tA -c "select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('create_my_shop', 'my_studio_workspaces')")"
[ "$LEFT" = "0" ] || { echo "rollback left $LEFT multi-shop function(s) behind" >&2; exit 1; }
load "$MULTI_MIGRATION"
load "$MULTI_TEST"
echo "OK: all SQL tests passed (multi-shop rollback and reload checked)"
