# Codi — Đơn hàng dùng chung, tiền tệ và link khách: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Codi orders from one browser's localStorage onto Supabase staging behind the Studio login (two equal owners, many devices), add ~150 currencies with daily rates, and give every order a private customer link with deposit choice (50–100%), VietQR and a manual "money received" confirmation.

**Architecture:** Postgres tables with RLS keyed on a single helper `public.is_shop_owner(ws uuid)`; every owner write goes through `SECURITY INVOKER` RPC functions that check a `version` number and write the activity log in the same transaction. Customers never get a Supabase session: a public Edge Function `order-link` resolves the token from the URL hash and returns a whitelisted view. Static pages on GitHub Pages: a staging owner page `don-hang-staging/` and a customer page `don/`, sharing pure ES modules in `shared/` that are unit-tested with `node --test`.

**Tech Stack:** Static HTML + Tailwind CDN + `@supabase/supabase-js@2.95.3` via esm.sh (same as Studio), Supabase Postgres/Auth/Edge Functions (Deno), `node --test`, a local throwaway Postgres 16 (`initdb`) for SQL tests, `deno test` for Edge Function logic.

**Spec:** `docs/superpowers/specs/2026-12-14-codi-don-hang-chung-va-link-khach-design.md`

## Global Constraints

- Work only on Supabase staging `eacmockbnbtamfsxrmmc` and the staging n8n workflow `404GXg5d0zjwblII`. Do not change `index.html` (the live app), the production n8n workflow, or the real `Codi_Orders` sheet.
- Every permission is enforced by RLS or inside an Edge Function. Hiding something in the UI is never the protection.
- Customer page shows only: shop name, order code, customer name, items (name, variant, qty, image, sale subtotal), total, tracking step, tracking codes, chosen deposit %, amounts paid, remaining, VN shipping fee, QR, transfer note, deposit policy. Never: full phone, internal notes, unit/import price, profit, exchange rate, other orders.
- Deposit floor is 50% of `sale_price`, ceiling 100%. Nothing below 50% is ever stored as a payment.
- At most two payments per order: `deposit`, then `settlement` (= `sale_price − deposit + vn_ship`).
- Moving an order to tracking step 4 ("Về kho") requires `vn_ship` (0 allowed).
- After the first confirmed payment the order's exchange rate is locked.
- Customer link token lives after `#`, is ≥ 32 random bytes base64url, and is unrelated to the order code.
- No tokens, keys or full bank numbers in logs or source. Telegram secrets stay `STUDIO_TELEGRAM_TOKEN` / `STUDIO_TELEGRAM_CHAT`.
- UI: Be Vietnam Pro; ink `#0f172a`, muted `#475569`, accent `#4f46e5` / `#3730a3` / `#eef2ff`, ground `#f6f7fb`; mobile first at 390px. Layout per "Bản chốt" boards in https://claude.ai/artifact/Hcj3zKUDEydNYXECwtwUbq.
- All user-facing copy is Vietnamese.
- Multi-shop ready: new pages never hard-code a workspace id. The active shop comes from `my_workspaces()` after login. Telegram notifications go only to the shop's own `shop_settings.telegram_chat_id`; there is no fallback to another shop's chat.

## Review Focus

1. **Legacy orders with missing or odd fields** (no `items`, `depositPct` absent, `currency` not in the list, `exchangeRate` 0, duplicate `orderCode`): the import keeps every order with safe defaults and reports what it changed. Test in Task 9.
2. **A rotated, mistyped or non-existent customer token**: the same "Link không còn hiệu lực" response, with no difference that reveals whether an order exists. Test in Task 5.
3. **Rounding at the 50% floor on odd totals** (for example 1.230.001đ): the minimum is `ceil(total / 2)`, so rounding can never let a deposit below 50% through. Test in Task 2, with the same rule in SQL in Task 4.
4. **The customer taps "Tôi đã chuyển khoản" twice, or on two devices**: one open report per order and payment kind, and one Telegram message. Test in Task 5.
5. **Two owners confirm the same deposit from two tabs**: the second confirm gets `VERSION_CONFLICT` and no second payment row is created. Test in Task 4.

---

## File Structure

```
supabase/
  schema/existing.sql              # dump of current staging public schema (Task 0, read-only reference)
  functions/studio-api/            # downloaded current source (Task 0, unchanged)
  migrations/20261214000100_orders_core.sql     # tables, is_shop_owner, RLS (Task 3)
  migrations/20261214000200_orders_rpc.sql      # write RPCs (Task 4)
  migrations/20261214000300_fx_schedule.sql     # pg_cron job for fx-rates (Task 6)
  functions/_shared/order_view.ts  # pure: whitelist + token checks (Task 5)
  functions/order-link/index.ts    # public customer endpoint (Task 5)
  functions/fx-rates/index.ts      # daily rate fetch (Task 6)
  functions/orders-sync/index.ts   # n8n pulls changed orders (Task 7)
  tests/auth_stub.sql              # local stand-in for Supabase auth schema/roles (Task 1)
  tests/*.test.sql                 # SQL assertions (Tasks 3–4)
shared/
  money.mjs   # totals, deposit floor, settlement, transfer note, VietQR payload (Task 2)
  fx.mjs      # currency list, effective rate, conversion (Task 2)
  legacy.mjs  # map old localStorage orders → import payload (Task 9)
tests/*.test.mjs                   # node --test (Tasks 2, 9)
scripts/test-db.sh                 # spins up local Postgres, runs SQL tests (Task 1)
don-hang-staging/index.html        # owner app (Tasks 8, 9)
don-hang-staging/orders-api.mjs    # supabase client + RPC wrappers (Task 8)
don/index.html, don/khach.mjs      # customer page (Task 10)
package.json                       # "test", "test:db"
```

---

### Task 0: Access and schema discovery

The container's network currently blocks `*.supabase.co` and `api.supabase.com`. A Supabase access token is also needed.

**Files:**
- Create: `supabase/schema/existing.sql`, `supabase/functions/studio-api/**`, `supabase/config.toml`

**Interfaces:**
- Produces: the real table and column names for workspaces and memberships. These are written into the top of the Task 3 migration as `is_shop_owner`. Every later task depends only on `is_shop_owner(ws uuid) returns boolean` and `public.member_label(uid uuid) returns text` (a member's email).

- [ ] **Step 1:** Ask the user to allow `api.supabase.com` and `eacmockbnbtamfsxrmmc.supabase.co` for this environment. Request a Supabase personal access token through the credential form for `api.supabase.com`. Never ask for it in chat.
- [ ] **Step 2:** Run `npx supabase@3.6.0 link --project-ref eacmockbnbtamfsxrmmc`, then `npx supabase@3.6.0 db dump --schema public,storage -f supabase/schema/existing.sql`, then `npx supabase@3.6.0 functions download studio-api`. Expected: the files exist, and `grep -n "create table" supabase/schema/existing.sql` lists the workspace and member tables.
- [ ] **Step 3:** Record in this plan, under this step, the member table name and its columns (workspace id, user id, role). Also note whether a `viewer` role exists.

  **Findings (staging `eacmockbnbtamfsxrmmc`, 2026-12-14):**
  - Workspace table `public.studio_workspaces` (`id uuid pk default gen_random_uuid()`, `name text`, `state jsonb`, `revision int`).
  - Member table `public.studio_members` (`workspace_id uuid`, `user_id uuid` -> `auth.users(id)`, `role text`), pk `(workspace_id, user_id)`. RLS on; `authenticated` has SELECT only via policy `studio_member_self_read` (`user_id = auth.uid()`); writes only via `service_role`.
  - Roles: `owner`, `editor`, `viewer` (CHECK constraint, so `viewer` exists). Currently 1 row, role `owner`. `is_shop_owner(ws)` should be: exists member with `workspace_id = ws`, `user_id = auth.uid()`, `role = 'owner'`.
  - Other tables: `studio_posts`, `studio_inbox` (both keyed `(workspace_id, id text)`); functions `studio_claim`, `studio_save_workspace` (service_role only). Storage bucket `studio-images` (private, 5 MB, jpeg/png/webp), policies `studio_image_read` / `studio_image_write` check `studio_members`.
  - Extensions installed: pgcrypto, uuid-ossp, supabase_vault, pg_stat_statements. `pg_cron` and `pg_net` are available but NOT installed (Task 6 migration must `create extension`).
  - Invite path: `studio-api` (single `POST` endpoint dispatching on `body.action`: tick, javis_ingest, read, save, generate_plan, rewrite_caption, approve_post, reschedule_post, mark_published) has NO invite/member-management action and no `auth.admin` call. Members are added outside the function (Supabase dashboard / service_role insert into `studio_members`). It only reads role via `studio_members` and rejects `viewer` writes.
  - CLI 3.6.0 `init` produced `supabase/config.jsonc` (no `config.toml`). `db dump` was not used (needs Docker/DB password); `existing.sql` was reconstructed from the catalog via the Management API read-only queries.
- [ ] **Step 4:** Commit with the message "Add current staging schema and studio-api source for reference".

### Task 1: Local test harness

**Files:**
- Create: `package.json`, `scripts/test-db.sh`, `supabase/tests/auth_stub.sql`

**Interfaces:**
- Produces: `npm test` runs `node --test tests/`. `npm run test:db` creates a fresh cluster under `$TMPDIR/codi-pg`, then loads in order: `auth_stub.sql`, `supabase/schema/existing.sql`, every file in `supabase/migrations/`, then each `supabase/tests/*.test.sql` with `psql -v ON_ERROR_STOP=1`. It exits non-zero on the first failed `ASSERT`.
- `auth_stub.sql` creates: the roles `anon`, `authenticated`, `service_role`; the schema `auth` with an `auth.users(id uuid, email text)` table; and `auth.uid()`, which returns `current_setting('request.jwt.claim.sub', true)::uuid`. Tests impersonate a user with `set local role authenticated; set local request.jwt.claim.sub = '<uuid>';`.

- [ ] **Step 1:** Write `supabase/tests/00_harness.test.sql`. It asserts that `auth.uid()` is null with no claim, and equals the uuid after it is set.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL, because the script does not exist yet.
- [ ] **Step 3:** Implement `scripts/test-db.sh` and `auth_stub.sql`. Use `/usr/lib/postgresql/16/bin/initdb` and `pg_ctl` on a unix socket, and tear down on exit.
- [ ] **Step 4:** Run `npm run test:db`. Expected: PASS. If `existing.sql` references extensions that are not installed locally, such as `pg_net` or `pg_cron`, stub them in `auth_stub.sql` with `create schema` and no-op functions.
- [ ] **Step 5:** Commit.

### Task 2: Money and currency logic (`shared/money.mjs`, `shared/fx.mjs`)

**Files:**
- Create: `shared/money.mjs`, `shared/fx.mjs`, `tests/money.test.mjs`, `tests/fx.test.mjs`

**Interfaces:**
- `itemSubtotalVnd({qty, unitPrice, shipFee, feeType: 'pct'|'fixed', feeVal}, rate) -> {baseVnd, profitVnd, subtotalVnd}`. This is the same formula as `calcItemTotals` in `index.html:1950`, moved here unchanged.
- `minDeposit(total) -> Math.ceil(total / 2)`
- `depositFor(total, pct) -> number`. Requires an integer `pct` from 50 to 100 and throws `RangeError('DEPOSIT_PCT')` otherwise. Returns `pct === 100 ? total : Math.max(minDeposit(total), Math.round(total * pct / 100))`.
- `checkDepositAmount(total, amount) -> {ok: true} | {ok: false, shortBy: number}`
- `settlementAmount({salePrice, depositPaid, vnShip}) -> salePrice - depositPaid + vnShip`. Throws `Error('VN_SHIP_REQUIRED')` when `vnShip` is null or undefined.
- `transferNote(orderCode, customerName, prefix='COC') -> string`, moved from `index.html:1758`.
- `vietQrPayload({bankId, accountNumber, amount, note}) -> string`, the EMVCo string. Move the generator and `BANK_BINS` that start at `index.html:1763` unchanged.
- `fx.mjs`: `CURRENCIES` is an array of `{code, name}` for every ISO 4217 code offered by the rate source, with Vietnamese names at least for VND, CNY, USD, JPY, KRW, EUR, GBP, HKD, TWD, THB, SGD, AUD. `PINNED = ['VND','CNY','USD','JPY','KRW']`. `sortedCurrencies(query) -> CURRENCIES filtered by code or name, PINNED first`. `effectiveRate(code, autoRates, overrides) -> {vndPerUnit, source: 'override'|'auto'}`, where VND always returns 1. `toVnd(amount, vndPerUnit) -> Math.round(amount * vndPerUnit)`.

- [ ] **Step 1: Write failing tests.** Key assertions:

```js
assert.equal(minDeposit(1230001), 615001);                    // Review Focus 3
assert.equal(depositFor(1230000, 50), 615000);
assert.equal(depositFor(1230001, 50), 615001);
assert.equal(depositFor(1230000, 70), 861000);
assert.equal(depositFor(1230000, 100), 1230000);
assert.throws(() => depositFor(1230000, 49), /DEPOSIT_PCT/);
assert.deepEqual(checkDepositAmount(1230000, 600000), { ok: false, shortBy: 15000 });
assert.deepEqual(checkDepositAmount(1230000, 615000), { ok: true });
assert.equal(settlementAmount({ salePrice: 1230000, depositPaid: 615000, vnShip: 30000 }), 645000);
assert.throws(() => settlementAmount({ salePrice: 1, depositPaid: 1, vnShip: null }), /VN_SHIP_REQUIRED/);
assert.equal(transferNote('CD-0142', 'Lê Thị Lan'), 'COC CD-0142 LE THI LAN');
// vietQrPayload: freeze one known-good string produced by the current index.html generator for
// {bankId:'MB', accountNumber:'0123456789', amount:615000, note:'COC CD0142'} and assert equality, including the CRC.
assert.deepEqual(effectiveRate('CNY', { CNY: 3480 }, { CNY: 3650 }), { vndPerUnit: 3650, source: 'override' });
assert.deepEqual(effectiveRate('VND', {}, {}), { vndPerUnit: 1, source: 'auto' });
assert.deepEqual(sortedCurrencies('').slice(0, 5).map(c => c.code), PINNED);
assert.ok(CURRENCIES.length >= 140);
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL with module not found.
- [ ] **Step 3:** Implement the two modules.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 3: Core tables and RLS

**Files:**
- Create: `supabase/migrations/20261214000100_orders_core.sql`, `supabase/tests/10_rls.test.sql`

**Interfaces (tables; owners read them directly, all writes go through Task 4):**
- `shop_settings(workspace_id uuid pk, shop_name, shop_phone, bank_id, bank_number, bank_owner, deposit_policy text, default_deposit_pct int default 50 check (50..100), telegram_chat_id text, updated_at)`
- `my_workspaces() returns table(workspace_id uuid, shop_name text)`: the shops where `auth.uid()` is an owner, with the name from `shop_settings`, or `null` if none is set.
- `fx_rates(code text pk, vnd_per_unit numeric not null, fetched_at timestamptz)`: readable by `authenticated`, written only by `service_role`.
- `fx_overrides(workspace_id, code, vnd_per_unit numeric > 0, updated_by uuid, updated_at, pk(workspace_id, code))`
- `orders(id uuid pk, workspace_id, order_code text, customer_name, customer_phone, eta, notes, policy, currency text, exchange_rate numeric, rate_locked bool default false, sale_price bigint, profit bigint, deposit_pct int check 50..100, vn_ship bigint null, status text check in ('pending','deposited','completed','cancelled'), tracking_step int check 0..4, customer_token text unique not null, version int default 1, legacy_id text, created_by uuid, updated_by uuid, created_at, updated_at, unique(workspace_id, order_code), unique(workspace_id, legacy_id))`
- `order_items(id, order_id fk cascade, position int, name, variant, qty int ≥1, unit_price numeric, ship_fee numeric, fee_type text, fee_val numeric, subtotal_vnd bigint, image_path text)`
- `order_tracking(id, order_id fk cascade, leg text check in ('cn','intl','vn'), code text, carrier text, note text)`
- `order_payments(id, order_id fk, kind text check in ('deposit','settlement'), amount bigint > 0, confirmed_by uuid, confirmed_at, unique(order_id, kind))`
- `payment_reports(id, order_id fk, kind, amount bigint, status text check in ('open','confirmed','dismissed'), created_at)` with a unique partial index on `(order_id, kind) where status = 'open'`.
- `order_activity(id bigserial, workspace_id, order_id, actor uuid, actor_label text, action text, detail jsonb, at timestamptz default now())`
- `is_shop_owner(ws uuid) returns boolean`, `STABLE SECURITY DEFINER`, built from the Task 0 member table.
- `member_label(uid uuid) returns text`, which reads the email from `auth.users`.
- RLS: for every table except `fx_rates`, an owner may `select` rows where `is_shop_owner(workspace_id)` holds, joining through `orders` for child tables. No `insert`, `update` or `delete` policies for `authenticated`. `anon` gets nothing.
- A trigger on the member table blocks deleting or downgrading the last owner of a workspace, with error `LAST_OWNER`.

- [ ] **Step 1: Write the failing SQL test** `10_rls.test.sql`. Seed users A and B as owners of workspace W1, user C as owner of W2, and one order in each workspace. Assert:
  - As A: `select count(*) from orders` = 1, and that row is W1's order.
  - As C: no rows from W1 in any of the 8 tables.
  - As `anon`: 0 rows everywhere.
  - As A: `insert into orders …` raises a permission error.
  - Deleting B and then A from W1 raises `LAST_OWNER` on A.
  - As A: `my_workspaces()` returns exactly W1. As C: exactly W2. As `anon`: an error or no rows.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL, because the relation does not exist.
- [ ] **Step 3:** Implement the migration.
- [ ] **Step 4:** Run `npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 4: Write RPCs with version check and activity log

**Files:**
- Create: `supabase/migrations/20261214000200_orders_rpc.sql`, `supabase/tests/20_rpc.test.sql`

**Interfaces:** All functions are `SECURITY DEFINER`, start with `if not is_shop_owner(...) then raise 'FORBIDDEN'`, take `p_expected_version int`, and raise `VERSION_CONFLICT` with detail `json {by: member_label(updated_by), at: updated_at}` when it does not match. Each one bumps `version`, sets `updated_by = auth.uid()`, inserts one `order_activity` row, and returns the full order as `jsonb`, in the same shape `orders-api.mjs` reads.
- `save_order(p_workspace uuid, p_order jsonb, p_expected_version int default null) returns jsonb`. A null version means create. This sets `customer_token = encode(gen_random_bytes(32),'base64')` made URL-safe (`+`→`-`, `/`→`_`, strip `=`). It replaces items and tracking rows wholesale. It raises `RATE_LOCKED` if `rate_locked` is set and the rate or currency changed. Activity is `created` or `edited`.
- `confirm_deposit(p_order uuid, p_amount bigint, p_expected_version int)`. Raises `DEPOSIT_BELOW_FLOOR` with detail `{shortBy}` when `p_amount < ceil(sale_price/2.0)`. Inserts a `deposit` payment, sets `status='deposited'`, sets `rate_locked=true`, and marks open `deposit` reports as `confirmed`.
- `set_step(p_order uuid, p_step int, p_vn_ship bigint, p_expected_version int)`. Step 4 requires a non-null `p_vn_ship` (error `VN_SHIP_REQUIRED`) and stores it.
- `confirm_settlement(p_order uuid, p_amount bigint, p_expected_version int)`. Requires an existing deposit and a non-null `vn_ship`. Inserts the `settlement` payment.
- `complete_order(p_order, p_expected_version)`. Requires `sum(payments) ≥ sale_price + vn_ship` (error `NOT_FULLY_PAID`).
- `cancel_order(p_order, p_expected_version)`.
- `rotate_customer_link(p_order, p_expected_version) returns jsonb`.
- `dismiss_report(p_report uuid)`, used by the "Chưa thấy tiền" button.
- `save_settings(p_workspace, p_settings jsonb)` and `set_fx_override(p_workspace, p_code, p_vnd_per_unit numeric /* null deletes */)`.
- `import_legacy_orders(p_workspace uuid, p_orders jsonb) returns jsonb {inserted, skipped}`. Upserts by `(workspace_id, legacy_id)`, so running it twice inserts nothing new. Imported orders keep their old status. If an old order is `deposited` or `completed`, insert its `depositAmount` as the deposit payment and set `rate_locked`.

- [ ] **Step 1: Write the failing SQL tests** `20_rpc.test.sql`. As owner A:
  - `save_order` creates an order with version 1, a 43-character token, and an activity row with action `created`.
  - `confirm_deposit(o, 600000, 1)` on a 1.230.000đ order raises `DEPOSIT_BELOW_FLOOR`.
  - `confirm_deposit(o, 615000, 1)` succeeds and returns version 2, `deposited` and `rate_locked`.
  - **Review Focus 5:** a second `confirm_deposit(o, 615000, 1)` raises `VERSION_CONFLICT`, and `count(order_payments) = 1`.
  - `set_step(o, 4, null, 2)` raises `VN_SHIP_REQUIRED`. `set_step(o, 4, 30000, 2)` succeeds.
  - `complete_order` before settlement raises `NOT_FULLY_PAID`. After `confirm_settlement(o, 645000, …)` it succeeds.
  - `save_order` changing the currency after the deposit raises `RATE_LOCKED`.
  - `rotate_customer_link` changes the token.
  - As C, every RPC on W1's order raises `FORBIDDEN`.
  - `import_legacy_orders` run twice with the same 2 orders returns `{inserted:2}` and then `{inserted:0, skipped:2}`.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Implement the RPCs.
- [ ] **Step 4:** Run `npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 5: Public customer endpoint `order-link`

**Files:**
- Create: `supabase/functions/_shared/order_view.ts`, `supabase/functions/_shared/order_view.test.ts`, `supabase/functions/order-link/index.ts`, `supabase/functions/telegram-test/index.ts`

**Interfaces:**
- `POST /functions/v1/order-link` with JSON body `{action: 'view'|'choose_deposit'|'report_transfer', token: string, pct?: number}`. It is deployed with `--no-verify-jwt` and uses the service role inside.
- Response for every bad or unknown token: `404 {message: 'Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.'}`. Tokens are checked against `/^[A-Za-z0-9_-]{43}$/` before any database query.
- `toCustomerView(orderRow, items, tracking, payments, settings, openReports) -> CustomerView`, which returns only these keys: `{shopName, orderCode, customerName, items:[{name, variant, qty, subtotalVnd, imageUrl}], total, step, tracking:[{leg, code, carrier}], depositPct, paid:{deposit, settlement}, vnShip, due, dueKind:'deposit'|'settlement'|null, qr:{payload, note}|null, policy, status, reportOpen:boolean}`. Item images use signed URLs that last 1 hour. `due` and `qr` come from `shared/money.mjs`, imported through a relative path.
- `choose_deposit` is allowed only while there is no deposit payment. It validates `pct` from 50 to 100.
- `report_transfer` inserts a `payment_reports` row for the current `dueKind`, with `on conflict do nothing` against the open-report index. Only when a row was actually inserted does it send Telegram, to `shop_settings.telegram_chat_id` of the order's shop with the bot token `STUDIO_TELEGRAM_TOKEN`, and only when that chat id is set: `🔔 <customerName> báo đã chuyển <amount> cho đơn <orderCode> (<kind>)`. If Telegram fails, the call still returns `200 {reportOpen:true}` and logs `telegram_failed` without the token.

- [ ] **Step 1: Write failing deno tests** in `order_view.test.ts`:
  - The output of `toCustomerView` for a row that contains `notes`, `profit`, `exchange_rate`, `customer_phone` and `unit_price` has exactly the whitelisted keys. Assert with `Object.keys` deep-equal, and check that none of those values appears in `JSON.stringify(view)`.
  - At step 4 with a deposit of 615000 and a VN shipping fee of 30000: `due` is 645000 and `dueKind` is `'settlement'`.
  - **Review Focus 2:** `resolveToken('short')` and an unknown 43-character token both give the same 404 body.
  - With two shops that have different chat ids, a report on shop 1's order calls Telegram with shop 1's chat id only. With no chat id set, Telegram is not called, and the report is still saved.
  - **Review Focus 4:** a handler test with a fake database and a fake Telegram. Calling `report_transfer` twice results in one insert and one Telegram call.
- `telegram-test`: `POST {workspace_id}` with the owner's JWT. It checks ownership by calling `my_workspaces()` as the user, then sends "Codi: kết nối Telegram thành công cho shop {shop_name}" to that shop's chat id. It returns `{ok:true}`, or `400 {message:'Chưa nhập chat Telegram'}`, or `502 {message:'Telegram từ chối: {description}'}`.

- [ ] **Step 2:** Run `npx deno@2 test supabase/functions/_shared/`. Expected: FAIL.
- [ ] **Step 3:** Implement `order_view.ts`, and keep `index.ts` as thin wiring.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Run `npx supabase@3.6.0 db push` to apply the Tasks 3–4 migrations to staging, then `npx supabase@3.6.0 functions deploy order-link --no-verify-jwt`. Check it with `curl -s -X POST …/functions/v1/order-link -d '{"action":"view","token":"x"}'`. Expected: 404 with the Vietnamese message.
- [ ] **Step 6:** Commit.

### Task 6: Daily exchange rates `fx-rates`

**Files:**
- Create: `supabase/functions/fx-rates/index.ts`, `supabase/functions/fx-rates/parse.test.ts`, `supabase/migrations/20261214000300_fx_schedule.sql`

**Interfaces:**
- The source is `https://open.er-api.com/v6/latest/USD` (free, about 160 codes). `parseRates(json) -> Array<{code, vndPerUnit}>` with `vndPerUnit = rates.VND / rates[code]`, rounded to 4 decimals. It throws if `result !== 'success'` or if VND is missing.
- The function upserts into `fx_rates`. `pg_cron` runs it every day at 01:05 Asia/Ho_Chi_Minh (18:05 UTC) through `net.http_post`, using the service key stored in Vault as `fx_rates_key`.

- [ ] **Step 1:** Write a test with a fixture `{result:'success', rates:{USD:1, VND:25500, CNY:7.25}}`. Expect CNY 3517.2414, USD 25500 and VND 1. A fixture with `result:'error'` throws.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement the function.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Deploy, invoke once, and check `select count(*) from fx_rates` ≥ 140.
- [ ] **Step 6:** Commit.

### Task 7: Google Sheets sync through n8n staging

**Files:**
- Create: `supabase/functions/orders-sync/index.ts`

**Interfaces:**
- `POST /functions/v1/orders-sync` with header `x-sync-key` = the secret `ORDERS_SYNC_KEY` and body `{workspace_id: uuid, since: ISO string|null}`. It returns only that shop's orders. It returns `{rows: [...], cursor: ISO}`.
- Each row has the 18 columns of the `Codi_Orders` Apps Script header, in order (`index.html` `GAS_SCRIPT_CODE`), plus `Mã vận đơn` (codes joined with ` | `) and `Người cập nhật cuối`.
- In the staging n8n workflow, add a branch on the existing 15-minute Schedule Trigger. It calls this function with the last cursor (kept in workflow static data), then does "Append or update row" into a new tab `Orders` of the test sheet `1yeJpvhEaJY5RAkr-Q4Ctn5dsj1noICeQqLjU4MXjr8M`, matching on `Mã đơn`. The production workflow is not touched.

- [ ] **Step 1:** Deploy the function and set `ORDERS_SYNC_KEY` in staging secrets. Have the user type the value into the n8n credential.
- [ ] **Step 2:** Call it with curl twice. Expected: the first call returns all orders, and the second call with the returned cursor returns `[]`.
- [ ] **Step 3:** Add the n8n branch, run it once by hand, change one order's step, and run it again. Expected: the same row updates in the `Orders` tab and no duplicate row appears.
- [ ] **Step 4:** Commit, and export the workflow JSON to `n8n/staging-orders-branch.json` without credentials.

### Task 8: Owner app — login, "Hôm nay", orders list, order editor

**Files:**
- Create: `don-hang-staging/index.html`, `don-hang-staging/orders-api.mjs`
- Modify: `studio-staging/index.html` (add a nav item "Đơn hàng" → `../don-hang-staging/`; read the active shop from localStorage key `codi_active_workspace`, falling back to `CODI_CLOUD.workspaceId` only when that key is empty)

**Interfaces:**
- `orders-api.mjs` exports:
  - `activeWorkspace() -> Promise<{id, shopName}|null>`: calls `my_workspaces()`. With one shop it stores that shop under `codi_active_workspace`. With several it returns the stored one if it is still valid, otherwise `null`, and the page then shows a shop picker. Also `setActiveWorkspace(id)`.
  - `signIn(email)`, `session()` and `signOut()`, using the same `CODI_CLOUD` config and supabase-js version as Studio. Same origin means the same session.
  - `listOrders({status?, q?})`, `getOrder(id)` and `todayCounts() -> {reportsOpen, toOrder, postsPending}`. For `postsPending`, reuse `studio-api` `read` and count posts with status `Draft`.
  - One wrapper per Task 4 RPC with the same parameter names in camelCase. Each one maps `VERSION_CONFLICT` to `class ConflictError {by, at}`, and `DEPOSIT_BELOW_FLOOR` to `class FloorError {shortBy}`.
  - `subscribe(onChange)`, using Supabase Realtime on `orders` for the workspace.
- Screens follow the "Bản chốt" boards:
  - **Hôm nay:** count tiles, "Xác nhận tiền vào" cards from open `payment_reports`, and recent orders.
  - **Đơn hàng:** list with status chips and search by code, name or phone.
  - **Order editor:** the existing calculator fields; a currency picker built on `sortedCurrencies`; an exchange-rate field prefilled from `effectiveRate` and disabled when `rate_locked`; tracking-code rows (leg, code, carrier); "Gửi link cho khách", which copies `Chào {tên}, shop gửi link theo dõi đơn {mã}: {origin}/Codi/don/#{token}`; and "Đổi link".
  - **Step change to 4:** opens a dialog "Phí ship nội địa VN" with a number field, where 0 is allowed.
  - **Confirm deposit:** the amount is prefilled from the report. On `FloorError` show `Khách chuyển thiếu {shortBy} để đủ cọc 50%`, with a copy-message button.
  - **On `ConflictError`:** toast `Đơn vừa được {by} cập nhật — đã tải lại bản mới`, then reload the order.
- Every order card and the order editor show the latest `order_activity` entry as `{actor_label} {action in Vietnamese} {HH:mm or dd/MM}`. The editor has a "Lịch sử" list with all entries.
- **Cài đặt:** shop info and bank details (`save_settings`), the deposit policy, fx overrides (`set_fx_override`), a "Chat Telegram nhận thông báo" field with a "Gửi tin thử" button (calls `telegram-test`), and the member list with an email invite (reuse Studio's invite path from Task 0's `studio-api`).

- [ ] **Step 1:** Write `tests/orders-api.test.mjs` with a fake supabase client. Assert that `activeWorkspace()` with one shop returns it and stores it, that with two shops and nothing stored it returns `null`, and that with zero shops it returns `null`. Also assert that a `VERSION_CONFLICT` error from `rpc()` becomes a `ConflictError` with `by`, a `DEPOSIT_BELOW_FLOOR` error becomes a `FloorError` with `shortBy` 15000, and `listOrders({status:'pending'})` calls `.eq('status','pending')`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `orders-api.mjs`, then the page.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Serve the page with `npx http-server@14 . -p 8080` and open it in Playwright with the Supabase calls stubbed. At 390px wide there is no horizontal scroll, and the "Hôm nay", list and editor screens render with the sample data.
- [ ] **Step 5:** Commit.

### Task 9: Import old orders

**Files:**
- Create: `shared/legacy.mjs`, `tests/legacy.test.mjs`
- Modify: `don-hang-staging/index.html` (Cài đặt → "Chuyển đơn từ máy này" and "Nhập file sao lưu (.json)")

**Interfaces:**
- `legacyToImport(oldOrders: any[], oldSettings: any) -> {orders: ImportOrder[], settings: object, warnings: string[]}`. Each `ImportOrder` has `legacy_id = old.id`, plus the old fields mapped to the Task 3 columns (`trackingStep` → `tracking_step`, `vnShip` → `vn_ship`, and so on). Old local storage keys are `STORAGE_ORDERS` and `STORAGE_SETTINGS`; read their exact string values from `index.html`. The backup file is the object written by the old "Xuất sao lưu (.json)" button; read its shape from `index.html`.
- Defaults, each of which adds a warning:
  - missing `depositPct` → 50
  - `depositPct` outside 50–100 → clamp
  - unknown currency → keep the code, plus warning
  - `exchangeRate` ≤ 0 → 1 if VND, otherwise the current auto rate at import time
  - no items → one item `{name: 'Đơn cũ', qty: 1, subtotalVnd: salePrice}`
  - duplicate `orderCode` → append `-2`, `-3`, …
- Old item images are data URLs. Upload them to the `studio-images` bucket under `<workspace>/orders/` and store the path. Skip and warn when larger than 5 MB.

- [ ] **Step 1:** Write the test. **Review Focus 1:** a fixture of 5 old orders covering each odd case above produces 5 import orders, the expected defaults, and one warning per fix. A normal order round-trips `salePrice`, `depositAmount` and `status` unchanged.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `legacy.mjs` and the two buttons, which call `importLegacyOrders` from Task 8. Show `Đã chuyển {inserted} đơn, bỏ qua {skipped} đơn đã có` and the warnings.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 10: Customer page `don/`

**Files:**
- Create: `don/index.html`, `don/khach.mjs`, `tests/khach.test.mjs`

**Interfaces:**
- `khach.mjs` exports `tokenFromHash(hash) -> string|null` and `render(view: CustomerView, root)`. The page calls `order-link` with `view` on load and on `hashchange`, and with `choose_deposit` when a 50% / 70% / Trả hết button is tapped. Buttons are hidden once `paid.deposit` exists. "Tôi đã chuyển khoản" calls `report_transfer`, then changes into the disabled text "Đã báo shop, chờ shop xác nhận" while `reportOpen` is true.
- The QR image is drawn locally from `view.qr.payload` with the QR library the old app already loads from cdn.jsdelivr (same pinned version). Layout follows the "Bản chốt · Khách mở link" board.
- The page sets `<meta name="robots" content="noindex">` and `referrer` `no-referrer`.

- [ ] **Step 1:** Write the tests:
  - `tokenFromHash('#abc')` returns `'abc'`, and `tokenFromHash('')` returns `null`.
  - `render` with a view at step 4 shows "Phí ship" and the settlement amount 645.000đ.
  - `render` with `reportOpen: true` disables the report button.
  - `render` with the 404 response shows the message "Link không còn hiệu lực…" and nothing else.

  Use `node --test` with a minimal DOM from `linkedom@0.18`, as a dev dependency.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement the page.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Serve the page locally and open it with Playwright at 390px, with `order-link` stubbed. There is no horizontal scroll, and tapping 70% updates the amount and the QR.
- [ ] **Step 5:** Commit.

### Task 11: Deploy to staging and acceptance with the user

- [ ] **Step 1:** Push the branch and open a PR into `main`. After the user approves the merge, GitHub Pages serves `/Codi/don-hang-staging/` and `/Codi/don/`. If the Pages run gets stuck queued again, ask the user to re-save the Pages source in the repository settings.
- [ ] **Step 2:** Walk through with the user, on two devices and with both owners:
  - log in
  - in Cài đặt, enter the shop's Telegram chat and press "Gửi tin thử"
  - import old orders from the device that has them
  - create an order in CNY
  - send the link to a third phone
  - on the third phone, choose 70% and report the transfer
  - on device 2, see the card (and the Telegram message, if the new token is in place) and confirm 600.000đ, which must be refused with the shortfall, then confirm the right amount
  - move the order to step 4 with the shipping fee
  - see the settlement QR on the customer's phone
  - confirm the settlement and complete the order
  - check that the `Orders` tab in the test Sheet shows the final state
- [ ] **Step 3:** Record the results in `docs/superpowers/plans/2026-12-14-acceptance.md` and commit.
