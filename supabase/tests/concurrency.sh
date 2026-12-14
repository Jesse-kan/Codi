#!/usr/bin/env bash
# Two-session race: two owners of one workspace are removed concurrently.
# At least one must fail with LAST_OWNER; the workspace must keep >= 1 owner.
# Invoked by scripts/test-db.sh with CONC_PSQL set to a full psql command line.
set -uo pipefail
P="$CONC_PSQL"
W=99999999-0000-0000-0000-000000000099
A=99999999-0000-0000-0000-0000000000a1
B=99999999-0000-0000-0000-0000000000b2

$P -v ON_ERROR_STOP=1 >/dev/null <<SQL
insert into auth.users(id,email) values ('$A','race-a@t.test'),('$B','race-b@t.test');
insert into public.studio_workspaces(id,name) values ('$W','race');
insert into public.studio_members values ('$W','$A','owner'),('$W','$B','owner');
SQL

OUT1=$(mktemp); OUT2=$(mktemp)
# session 1: remove B, then hold the transaction open
$P >"$OUT1" 2>&1 <<SQL &
begin;
delete from public.studio_members where workspace_id='$W' and user_id='$B';
select pg_sleep(2);
commit;
SQL
PID1=$!
sleep 0.7
# session 2: remove A while session 1 is still open
$P >"$OUT2" 2>&1 <<SQL
begin;
delete from public.studio_members where workspace_id='$W' and user_id='$A';
commit;
SQL
wait $PID1

LEFT=$($P -At -c "select count(*) from public.studio_members where workspace_id='$W' and role='owner'")
$P -v ON_ERROR_STOP=1 >/dev/null -c "delete from public.studio_workspaces where id='$W'; delete from auth.users where id in ('$A','$B');"

rc=0
if [ "$LEFT" -lt 1 ]; then echo "FAIL concurrency: owners_left = $LEFT"; rc=1; fi
if ! cat "$OUT1" "$OUT2" | grep -q LAST_OWNER; then echo "FAIL concurrency: no session got LAST_OWNER"; rc=1; fi
rm -f "$OUT1" "$OUT2"
[ $rc -eq 0 ] && echo "concurrency OK: owners_left = $LEFT"
exit $rc
