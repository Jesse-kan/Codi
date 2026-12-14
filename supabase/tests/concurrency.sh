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

# ---- race 2: owner confirm_deposit vs customer_choose_deposit (never change % after a deposit)
W2=99999999-0000-0000-0000-000000000088
U2=99999999-0000-0000-0000-0000000000c3
O2=99999999-0000-0000-0000-0000000000d4
$P -v ON_ERROR_STOP=1 >/dev/null <<SQL
insert into auth.users(id,email) values ('$U2','race-c@t.test');
insert into public.studio_workspaces(id,name) values ('$W2','race2');
insert into public.studio_members values ('$W2','$U2','owner');
insert into public.orders(id,workspace_id,order_code,sale_price,deposit_pct,customer_token)
  values ('$O2','$W2','R1',1000000,50,repeat('r',43));
SQL
OUT3=$(mktemp); OUT4=$(mktemp)
$P >"$OUT3" 2>&1 <<SQL &
begin;
set local role authenticated;
set local request.jwt.claim.sub = '$U2';
select public.confirm_deposit('$O2', 500000, 1);
select pg_sleep(2);
commit;
SQL
PID3=$!
sleep 0.7
$P >"$OUT4" 2>&1 <<SQL
set role service_role;
select public.customer_choose_deposit('$O2', 80);
SQL
wait $PID3
PCT=$($P -At -c "select deposit_pct from public.orders where id='$O2'")
NPAY=$($P -At -c "select count(*) from public.order_payments where order_id='$O2'")
$P -v ON_ERROR_STOP=1 >/dev/null -c "delete from public.studio_workspaces where id='$W2'; delete from auth.users where id='$U2';"
if [ "$NPAY" != "1" ]; then echo "FAIL race2: owner deposit not stored ($NPAY)"; rc=1; fi
if [ "$PCT" != "50" ]; then echo "FAIL race2: deposit_pct changed to $PCT after deposit confirmed"; rc=1; fi
if ! grep -q DEPOSIT_EXISTS "$OUT4"; then echo "FAIL race2: customer choose not rejected"; rc=1; fi
rm -f "$OUT3" "$OUT4"
[ $rc -eq 0 ] && echo "race2 OK: customer choose rejected after deposit, pct=$PCT"
exit $rc
