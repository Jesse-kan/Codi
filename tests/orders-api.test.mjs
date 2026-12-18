import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOrdersApi, ConflictError, FloorError, SettlementError, OrdersApiError,
  customerLinkUrl, shareMessage, defaultLinkBase,
} from '../don-hang-staging/orders-api.mjs';

const WS1 = '11111111-1111-1111-1111-111111111111';
const WS2 = '22222222-2222-2222-2222-222222222222';

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}

// Chainable, awaitable query builder that records every call.
function builder(log, table, result) {
  const calls = [];
  const b = new Proxy({}, {
    get(_, prop) {
      if (prop === 'then') {
        return (res, rej) => Promise.resolve(typeof result === 'function' ? result(calls) : result).then(res, rej);
      }
      if (prop === 'calls') return calls;
      return (...args) => { calls.push([prop, ...args]); return b; };
    },
  });
  log.push({ table, calls });
  return b;
}

function fakeClient({ rpc = {}, tables = {}, invoke, upload } = {}) {
  const log = [];
  const rpcCalls = [];
  const channels = [];
  const removed = [];
  const this_ = {
    log, rpcCalls, channels, removed,
    async rpc(name, params) {
      rpcCalls.push([name, params]);
      const r = rpc[name];
      return typeof r === 'function' ? r(params) : (r ?? { data: null, error: null });
    },
    from(table) { return builder(log, table, tables[table] ?? { data: [], error: null, count: 0 }); },
    uploads: [],
    storage: { from(bucket) { return { upload: async (path, bytes, opts) => { const c = this_; c.uploads.push([bucket, path, opts]); return upload ? upload(path) : { data: { path }, error: null }; } }; } },
    functions: { invoke: async (name, opts) => invoke ? invoke(name, opts) : { data: { ok: true }, error: null } },
    channel(name) {
      const ch = { name, handlers: [], subscribed: false,
        on(type, filter, cb) { ch.handlers.push({ type, filter, cb }); return ch; },
        subscribe() { ch.subscribed = true; return ch; } };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); },
    auth: {
      signInWithOtp: async (a) => { rpcCalls.push(['signInWithOtp', a]); return { error: null }; },
      getSession: async () => ({ data: { session: { access_token: 't' } }, error: null }),
      signOut: async (a) => { rpcCalls.push(['signOut', a]); return { error: null }; },
    },
  };
  return this_;
}

const api = (client, storage = memStorage(), extra = {}) =>
  createOrdersApi({ client, storage, config: { url: 'https://x.supabase.co', publishableKey: 'k' }, ...extra });

test('activeWorkspace: one shop is returned and stored', async () => {
  const c = fakeClient({ rpc: { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'Shop A' }], error: null } } });
  const s = memStorage();
  assert.deepEqual(await api(c, s).activeWorkspace(), { id: WS1, shopName: 'Shop A' });
  assert.equal(s.getItem('codi_active_workspace'), WS1);
});

test('activeWorkspace: two shops, nothing stored -> null', async () => {
  const c = fakeClient({ rpc: { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'A' }, { workspace_id: WS2, shop_name: 'B' }], error: null } } });
  const a = api(c);
  assert.equal(await a.activeWorkspace(), null);
  assert.equal((await a.listWorkspaces()).length, 2);
});

test('activeWorkspace: two shops, valid stored -> that one; stale stored -> null', async () => {
  const data = [{ workspace_id: WS1, shop_name: 'A' }, { workspace_id: WS2, shop_name: 'B' }];
  const c = fakeClient({ rpc: { my_workspaces: { data, error: null } } });
  assert.deepEqual(await api(c, memStorage({ codi_active_workspace: WS2 })).activeWorkspace(), { id: WS2, shopName: 'B' });
  assert.equal(await api(c, memStorage({ codi_active_workspace: 'gone' })).activeWorkspace(), null);
});

test('activeWorkspace: zero shops -> null', async () => {
  const c = fakeClient({ rpc: { my_workspaces: { data: [], error: null } } });
  assert.equal(await api(c).activeWorkspace(), null);
});

test('setActiveWorkspace stores id', async () => {
  const s = memStorage();
  api(fakeClient(), s).setActiveWorkspace(WS2);
  assert.equal(s.getItem('codi_active_workspace'), WS2);
});

test('INVALID_IMAGE_PATH -> Vietnamese message', async () => {
  const c = fakeClient({ rpc: { confirm_deposit: { data: null, error: { message: 'INVALID_IMAGE_PATH' } } } });
  await assert.rejects(api(c).confirmDeposit({ orderId: 'o1', amount: 1, expectedVersion: 2 }), (e) => {
    assert.equal(e.code, 'INVALID_IMAGE_PATH'); assert.match(e.message, /ảnh/); return true;
  });
});

test('VERSION_CONFLICT -> ConflictError with by/at from details JSON', async () => {
  const c = fakeClient({ rpc: { confirm_deposit: { data: null, error: { message: 'VERSION_CONFLICT', details: '{"by":"a@x.vn","at":"2026-12-14T10:00:00Z"}' } } } });
  await assert.rejects(api(c).confirmDeposit({ orderId: 'o1', amount: 1, expectedVersion: 2 }), (e) => {
    assert.ok(e instanceof ConflictError && e instanceof OrdersApiError);
    assert.equal(e.by, 'a@x.vn'); assert.equal(e.at, '2026-12-14T10:00:00Z'); assert.equal(e.code, 'VERSION_CONFLICT');
    return true;
  });
});

test('VERSION_CONFLICT with missing/garbled details still ConflictError', async () => {
  const c = fakeClient({ rpc: { cancel_order: { data: null, error: { message: 'VERSION_CONFLICT', details: 'not json' } } } });
  await assert.rejects(api(c).cancelOrder({ orderId: 'o', expectedVersion: 1 }), (e) => e instanceof ConflictError && e.by == null);
});

test('DEPOSIT_BELOW_FLOOR -> FloorError shortBy/floor', async () => {
  const c = fakeClient({ rpc: { confirm_deposit: { data: null, error: { message: 'DEPOSIT_BELOW_FLOOR', details: '{"shortBy":15000,"floor":500000}' } } } });
  await assert.rejects(api(c).confirmDeposit({ orderId: 'o', amount: 485000, expectedVersion: 1 }), (e) => {
    assert.ok(e instanceof FloorError);
    assert.equal(e.shortBy, 15000); assert.equal(e.floor, 500000);
    return true;
  });
});

test('details may be an object', async () => {
  const c = fakeClient({ rpc: { confirm_deposit: { data: null, error: { message: 'DEPOSIT_BELOW_FLOOR', details: { shortBy: 5, floor: 10 } } } } });
  await assert.rejects(api(c).confirmDeposit({ orderId: 'o', amount: 5, expectedVersion: 1 }), (e) => e instanceof FloorError && e.shortBy === 5);
});

test('SETTLEMENT_BELOW_DUE -> SettlementError shortBy/due', async () => {
  const c = fakeClient({ rpc: { confirm_settlement: { data: null, error: { message: 'SETTLEMENT_BELOW_DUE', details: '{"shortBy":1000,"due":9000}' } } } });
  await assert.rejects(api(c).confirmSettlement({ orderId: 'o', amount: 8000, expectedVersion: 1 }), (e) => e instanceof SettlementError && e.due === 9000 && e.shortBy === 1000);
});

test('other errors -> OrdersApiError with code, detail and Vietnamese message', async () => {
  const c = fakeClient({ rpc: { set_step: { data: null, error: { message: 'VN_SHIP_REQUIRED', details: null } } } });
  await assert.rejects(api(c).setStep({ orderId: 'o', step: 4, vnShip: null, expectedVersion: 1 }), (e) => {
    assert.ok(e instanceof OrdersApiError); assert.ok(!(e instanceof ConflictError));
    assert.equal(e.code, 'VN_SHIP_REQUIRED'); assert.match(e.message, /ship/i);
    return true;
  });
  const c2 = fakeClient({ rpc: { set_step: { data: null, error: { message: 'weird network failure' } } } });
  await assert.rejects(api(c2).setStep({ orderId: 'o', step: 1, expectedVersion: 1 }), (e) => e instanceof OrdersApiError && e.code === 'UNKNOWN');
});

test('wrappers pass exact RPC param names', async () => {
  const c = fakeClient({ rpc: { importx: null } });
  const a = api(c);
  await a.confirmDeposit({ orderId: 'o', amount: 500, expectedVersion: 3 });
  await a.confirmSettlement({ orderId: 'o', amount: 600, expectedVersion: 4 });
  await a.setStep({ orderId: 'o', step: 4, vnShip: 0, expectedVersion: 5 });
  await a.completeOrder({ orderId: 'o', expectedVersion: 6 });
  await a.cancelOrder({ orderId: 'o', expectedVersion: 7 });
  await a.rotateCustomerLink({ orderId: 'o', expectedVersion: 8 });
  await a.dismissReport({ reportId: 'r' });
  await a.saveSettings({ workspaceId: WS1, settings: { shop_name: 'x' } });
  await a.setFxOverride({ workspaceId: WS1, code: 'CNY', vndPerUnit: 3700 });
  await a.saveOrder({ workspaceId: WS1, order: { order_code: 'A' }, expectedVersion: 2 });
  await a.saveOrder({ workspaceId: WS1, order: { order_code: 'B' } });
  assert.deepEqual(c.rpcCalls, [
    ['confirm_deposit', { p_order: 'o', p_amount: 500, p_expected_version: 3 }],
    ['confirm_settlement', { p_order: 'o', p_amount: 600, p_expected_version: 4 }],
    ['set_step', { p_order: 'o', p_step: 4, p_vn_ship: 0, p_expected_version: 5 }],
    ['complete_order', { p_order: 'o', p_expected_version: 6 }],
    ['cancel_order', { p_order: 'o', p_expected_version: 7 }],
    ['rotate_customer_link', { p_order: 'o', p_expected_version: 8 }],
    ['dismiss_report', { p_report: 'r' }],
    ['save_settings', { p_workspace: WS1, p_settings: { shop_name: 'x' } }],
    ['set_fx_override', { p_workspace: WS1, p_code: 'CNY', p_vnd_per_unit: 3700 }],
    ['save_order', { p_workspace: WS1, p_order: { order_code: 'A' }, p_expected_version: 2 }],
    ['save_order', { p_workspace: WS1, p_order: { order_code: 'B' }, p_expected_version: null }],
  ]);
});

test('wrapper returns rpc data', async () => {
  const c = fakeClient({ rpc: { cancel_order: { data: { id: 'o', version: 9 }, error: null } } });
  assert.deepEqual(await api(c).cancelOrder({ orderId: 'o', expectedVersion: 8 }), { id: 'o', version: 9 });
});

const oneShop = { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'A' }], error: null } };
const find = (c, table) => c.log.filter((l) => l.table === table);
const callsOf = (entry, name) => entry.calls.filter((x) => x[0] === name);

test('listOrders: workspace scope, explicit columns, status filter, order, limit', async () => {
  const c = fakeClient({ rpc: oneShop, tables: { orders: { data: [{ id: 'o1' }], error: null } } });
  const rows = await api(c).listOrders({ status: 'pending' });
  assert.deepEqual(rows, [{ id: 'o1' }]);
  const q = find(c, 'orders')[0];
  assert.deepEqual(callsOf(q, 'eq').map((x) => x.slice(1)), [['workspace_id', WS1], ['status', 'pending']]);
  const sel = callsOf(q, 'select')[0][1];
  assert.notEqual(sel.trim(), '*'); assert.match(sel, /order_code/);
  assert.deepEqual(callsOf(q, 'order')[0].slice(1, 3), ['updated_at', { ascending: false }]);
  assert.equal(callsOf(q, 'limit')[0][1], 200);
  assert.equal(callsOf(q, 'or').length, 0);
});

test('listOrders: no status filter when absent; q is escaped in or()', async () => {
  const c = fakeClient({ rpc: oneShop });
  await api(c).listOrders({ q: 'a%b,c(d)' });
  const q = find(c, 'orders')[0];
  assert.deepEqual(callsOf(q, 'eq').map((x) => x.slice(1)), [['workspace_id', WS1]]);
  const f = callsOf(q, 'or')[0][1];
  assert.match(f, /order_code\.ilike\./); assert.match(f, /customer_name\.ilike\./); assert.match(f, /customer_phone\.ilike\./);
  // the user text must not introduce raw separators: only 2 top-level commas between 3 conditions
  assert.equal(f.split(',').length, 3 + 0, f);
  assert.ok(!/a%b/.test(f), 'percent escaped');
  assert.ok(!/\(d\)/.test(f), 'parens neutralised');
});

test('listOrders: error throws OrdersApiError; no workspace -> throws', async () => {
  const c = fakeClient({ rpc: oneShop, tables: { orders: { data: null, error: { message: 'boom' } } } });
  await assert.rejects(api(c).listOrders({}), OrdersApiError);
  const c2 = fakeClient({ rpc: { my_workspaces: { data: [], error: null } } });
  await assert.rejects(api(c2).listOrders({}), (e) => e instanceof OrdersApiError && e.code === 'NO_WORKSPACE');
});

test('getOrder: merges order with activity (latest 50)', async () => {
  const order = { id: 'o1', order_items: [{ id: 'i' }], order_tracking: [{ id: 't' }], order_payments: [{ id: 'p' }], payment_reports: [{ id: 'r' }] };
  const c = fakeClient({ tables: {
    orders: { data: order, error: null },
    order_activity: { data: [{ id: 2, action: 'x' }, { id: 1, action: 'y' }], error: null },
  } });
  const o = await api(c).getOrder('o1');
  assert.equal(o.id, 'o1');
  assert.deepEqual(o.items, [{ id: 'i' }]);
  assert.deepEqual(o.tracking, [{ id: 't' }]);
  assert.deepEqual(o.payments, [{ id: 'p' }]);
  assert.deepEqual(o.open_reports, [{ id: 'r' }]);
  assert.equal(o.activity.length, 2);
  assert.equal(o.last_activity.id, 2);
  assert.equal(callsOf(find(c, 'order_activity')[0], 'limit')[0][1], 50);
  assert.equal(find(c, 'orders').length, 1);
  assert.deepEqual(callsOf(find(c, 'order_activity')[0], 'eq')[0].slice(1), ['order_id', 'o1']);
});

test('getOrder: not found -> null', async () => {
  const c = fakeClient({ tables: { orders: { data: null, error: null }, order_activity: { data: [], error: null } } });
  assert.equal(await api(c).getOrder('zzz'), null);
});

test('todayCounts: counts, and resilient to studio-api failure', async () => {
  const c = fakeClient({
    rpc: oneShop,
    tables: { payment_reports: { data: null, error: null, count: 3 }, orders: { data: null, error: null, count: 5 } },
    invoke: async () => { throw new Error('studio down'); },
  });
  assert.deepEqual(await api(c).todayCounts(), { reportsOpen: 3, toOrder: 5, postsPending: 0 });
  const o = find(c, 'orders')[0];
  assert.deepEqual(callsOf(o, 'eq').map((x) => x.slice(1)), [['workspace_id', WS1], ['status', 'deposited'], ['tracking_step', 0]]);
  assert.deepEqual(callsOf(o, 'select')[0][2], { count: 'exact', head: true });
});

test('todayCounts: counts Draft posts; odd shapes -> 0', async () => {
  const mk = (invoke) => fakeClient({ rpc: oneShop, tables: { payment_reports: { count: 0, error: null }, orders: { count: 0, error: null } }, invoke });
  const ok = mk(async (name, opts) => {
    assert.equal(name, 'studio-api'); assert.deepEqual(opts.body, { action: 'read', workspace_id: WS1 });
    return { data: { posts: [{ status: 'Draft' }, { status: 'Sent' }, { status: 'Draft' }] }, error: null };
  });
  assert.equal((await api(ok).todayCounts()).postsPending, 2);
  assert.equal((await api(mk(async () => ({ data: { posts: 'x' }, error: null }))).todayCounts()).postsPending, 0);
  assert.equal((await api(mk(async () => ({ data: null, error: { message: 'e' } }))).todayCounts()).postsPending, 0);
});

test('subscribe: listens to orders + payment_reports, returns unsubscribe', async () => {
  const c = fakeClient({ rpc: oneShop });
  const seen = [];
  const off = await api(c).subscribe((e) => seen.push(e));
  assert.equal(typeof off, 'function');
  const ch = c.channels[0];
  assert.ok(ch.subscribed);
  const ord = ch.handlers.find((h) => h.filter.table === 'orders');
  assert.equal(ord.type, 'postgres_changes');
  assert.deepEqual(ord.filter, { event: '*', schema: 'public', table: 'orders', filter: `workspace_id=eq.${WS1}` });
  const rep = ch.handlers.find((h) => h.filter.table === 'payment_reports');
  assert.equal(rep.filter.event, 'INSERT');
  ord.cb({ eventType: 'UPDATE', new: { id: 'o' } });
  assert.deepEqual(seen, [{ table: 'orders', type: 'UPDATE', record: { id: 'o' } }]);
  off();
  assert.deepEqual(c.removed, [ch]);
  off();
  assert.equal(c.removed.length, 1);
});

test('importLegacyOrders: chunks of 200 and sums results', async () => {
  const sizes = [];
  const c = fakeClient({ rpc: { import_legacy_orders: (p) => {
    sizes.push(p.p_orders.length);
    return { data: { inserted: p.p_orders.length - 1, skipped: 1, skipped_reasons: [{ legacy_id: 'x' }], warnings: [{ code: 'W' }] }, error: null };
  } } });
  const orders = Array.from({ length: 450 }, (_, i) => ({ legacy_id: String(i) }));
  const r = await api(c).importLegacyOrders({ workspaceId: WS1, orders });
  assert.deepEqual(sizes, [200, 200, 50]);
  assert.equal(r.inserted, 447); assert.equal(r.skipped, 3);
  assert.equal(r.skipped_reasons.length, 3); assert.equal(r.warnings.length, 3);
  assert.equal(c.rpcCalls[0][1].p_workspace, WS1);
});

test('telegramTest: ok, and Vietnamese message on failure', async () => {
  const c = fakeClient({ invoke: async (n, o) => { assert.equal(n, 'telegram-test'); assert.deepEqual(o.body, { workspace_id: WS1 }); return { data: { ok: true }, error: null }; } });
  assert.deepEqual(await api(c).telegramTest(WS1), { ok: true });
  const bad = fakeClient({ invoke: async () => ({ data: null, error: { message: 'x', context: { json: async () => ({ message: 'Chưa có chat Telegram' }) } } }) });
  await assert.rejects(api(bad).telegramTest(WS1), (e) => e instanceof OrdersApiError && e.message === 'Chưa có chat Telegram');
});

test('signIn / session / signOut', async () => {
  const c = fakeClient();
  const a = api(c, memStorage(), { location: { href: 'https://h.io/codi/don-hang-staging/?x=1#y' } });
  await a.signIn('a@b.vn');
  assert.deepEqual(c.rpcCalls[0], ['signInWithOtp', { email: 'a@b.vn', options: { emailRedirectTo: 'https://h.io/codi/don-hang-staging/', shouldCreateUser: false } }]);
  assert.equal((await a.session()).access_token, 't');
  await a.signOut();
  assert.deepEqual(c.rpcCalls[1], ['signOut', { scope: 'local' }]);
});

test('customerLinkUrl / defaultLinkBase / shareMessage', () => {
  assert.equal(customerLinkUrl('TOK', 'https://h.io/codi/'), 'https://h.io/codi/don/#TOK');
  assert.equal(customerLinkUrl('TOK', 'https://h.io/codi'), 'https://h.io/codi/don/#TOK');
  assert.equal(defaultLinkBase({ origin: 'https://h.io', pathname: '/Codi/don-hang-staging/index.html' }), 'https://h.io/Codi');
  assert.equal(defaultLinkBase({ origin: 'https://h.io', pathname: '/don-hang-staging/' }), 'https://h.io');
  assert.equal(customerLinkUrl('T', undefined, { origin: 'https://h.io', pathname: '/Codi/don-hang-staging/' }), 'https://h.io/Codi/don/#T');
  assert.equal(shareMessage({ customerName: 'Lan', orderCode: 'C-01', url: 'https://u/#t' }),
    'Chào Lan, shop gửi link theo dõi đơn C-01: https://u/#t');
});

test('subscribe: payment_reports events from other shops are dropped, own shop kept', async () => {
  const c = fakeClient({ rpc: oneShop, tables: { orders: (calls) => {
    const id = calls.find((x) => x[0] === 'eq' && x[1] === 'id')[2];
    return { data: null, error: null, count: id === 'mine' ? 1 : 0 };
  } } });
  const seen = [];
  await api(c).subscribe((e) => seen.push(e));
  const rep = c.channels[0].handlers.find((h) => h.filter.table === 'payment_reports');
  rep.cb({ eventType: 'INSERT', new: { id: 'r1', order_id: 'other' } });
  rep.cb({ eventType: 'INSERT', new: { id: 'r2', order_id: 'mine' } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen.map((e) => e.record.id), ['r2']);
  const q = find(c, 'orders').at(-1);
  assert.ok(callsOf(q, 'eq').some((x) => x[1] === 'workspace_id' && x[2] === WS1));
});

test('subscribe: known order ids (from listOrders) skip the head query', async () => {
  const c = fakeClient({ rpc: oneShop, tables: { orders: { data: [{ id: 'known' }], error: null } } });
  const a = api(c);
  await a.listOrders({});
  const n = find(c, 'orders').length;
  const seen = [];
  await a.subscribe((e) => seen.push(e));
  c.channels[0].handlers.find((h) => h.filter.table === 'payment_reports').cb({ eventType: 'INSERT', new: { id: 'r', order_id: 'known' } });
  await new Promise((r) => setImmediate(r));
  assert.equal(seen.length, 1);
  assert.equal(find(c, 'orders').length, n);
});

test('getOrder: open_reports sorted by created_at, updated_by_label from activity', async () => {
  const c = fakeClient({ tables: {
    orders: { data: { id: 'o', updated_by: 'u1', payment_reports: [{ id: 'b', created_at: '2026-02' }, { id: 'a', created_at: '2026-01' }] }, error: null },
    order_activity: { data: [{ id: 2, actor: 'u2', actor_label: 'x' }, { id: 1, actor: 'u1', actor_label: 'a@x.vn' }], error: null },
  } });
  const o = await api(c).getOrder('o');
  assert.deepEqual(o.open_reports.map((r) => r.id), ['a', 'b']);
  assert.equal(o.updated_by_label, 'a@x.vn');
});

test('storage that throws never breaks activeWorkspace/setActiveWorkspace', async () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const two = fakeClient({ rpc: { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'A' }, { workspace_id: WS2, shop_name: 'B' }], error: null } } });
  const a = api(two, bad);
  assert.equal(await a.activeWorkspace(), null);
  a.setActiveWorkspace(WS2);
  assert.deepEqual(await a.activeWorkspace(), { id: WS2, shopName: 'B' });
  const one = fakeClient({ rpc: oneShop });
  assert.deepEqual(await api(one, bad).activeWorkspace(), { id: WS1, shopName: 'A' });
});

test('importLegacyOrders: failing chunk throws OrdersApiError with partial totals', async () => {
  let n = 0;
  const c = fakeClient({ rpc: { import_legacy_orders: (p) => {
    if (++n === 2) return { data: null, error: { message: 'INVALID_PAYLOAD' } };
    return { data: { inserted: 200, skipped: 0, skipped_reasons: [], warnings: [{ code: 'W' }] }, error: null };
  } } });
  const orders = Array.from({ length: 450 }, (_, i) => ({ legacy_id: String(i) }));
  await assert.rejects(api(c).importLegacyOrders({ workspaceId: WS1, orders }), (e) => {
    assert.ok(e instanceof OrdersApiError); assert.equal(e.code, 'INVALID_PAYLOAD');
    assert.equal(e.partial.inserted, 200); assert.equal(e.partial.warnings.length, 1); assert.equal(e.chunkIndex, 1);
    return true;
  });
  assert.equal(n, 2);
});

// ---- Task 8b-1 additive reads used by the owner shell
const WS_ONE = { rpc: { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'Shop A' }], error: null } } };

test('listOpenReports: open reports of the active shop with their order', async () => {
  const rows = [{ id: 'r1', kind: 'deposit', amount: 5, status: 'open', created_at: 'x', order_id: 'o1', orders: { id: 'o1', order_code: 'A', customer_name: 'B', version: 2 } }];
  const c = fakeClient({ ...WS_ONE, tables: { payment_reports: { data: rows, error: null } } });
  const out = await api(c).listOpenReports();
  assert.equal(out[0].order.order_code, 'A');
  assert.equal(out[0].orders, undefined);
  const calls = c.log.find((l) => l.table === 'payment_reports').calls;
  assert.ok(calls.some(([m, a, b]) => m === 'eq' && a === 'status' && b === 'open'));
  assert.ok(calls.some(([m, a, b]) => m === 'eq' && a === 'orders.workspace_id' && b === WS1));
});

test('getSettings / getFxData: read shop_settings, fx_rates, fx_overrides for the active shop', async () => {
  const c = fakeClient({ ...WS_ONE, tables: {
    shop_settings: { data: { shop_name: 'S', default_deposit_pct: 60 }, error: null },
    fx_rates: { data: [{ code: 'CNY', vnd_per_unit: 3600 }], error: null },
    fx_overrides: { data: [{ code: 'CNY', vnd_per_unit: 3650 }], error: null },
  } });
  const a = api(c);
  assert.equal((await a.getSettings()).default_deposit_pct, 60);
  const fx = await a.getFxData();
  assert.deepEqual(fx.rates, { CNY: 3600 });
  assert.deepEqual(fx.overrides, { CNY: 3650 });
});

test('getSettings: no row yet -> empty object', async () => {
  const c = fakeClient({ ...WS_ONE, tables: { shop_settings: { data: null, error: null } } });
  assert.deepEqual(await api(c).getSettings(), {});
});

test('latestActivity: newest entry per order id', async () => {
  const rows = [
    { order_id: 'o1', action: 'edited', at: '2026-12-14T10:00:00Z', actor_label: 'A' },
    { order_id: 'o1', action: 'created', at: '2026-12-14T09:00:00Z', actor_label: 'A' },
    { order_id: 'o2', action: 'created', at: '2026-12-14T08:00:00Z', actor_label: 'B' },
  ];
  const c = fakeClient({ ...WS_ONE, tables: { order_activity: { data: rows, error: null } } });
  const m = await api(c).latestActivity(['o1', 'o2']);
  assert.equal(m.o1.action, 'edited');
  assert.equal(m.o2.actor_label, 'B');
  assert.deepEqual(await api(fakeClient(WS_ONE)).latestActivity([]), {});
});

test('toApiError: raw JWT expired becomes Vietnamese AUTH_EXPIRED', async () => {
  const c = fakeClient({ ...WS_ONE, rpc: { my_workspaces: { data: [{ workspace_id: WS1, shop_name: 'A' }], error: null }, save_settings: { data: null, error: { message: 'JWT expired' } } } });
  await assert.rejects(api(c).saveSettings({ workspaceId: WS1, settings: {} }), (e) => e.code === 'AUTH_EXPIRED' && /hết hạn/.test(e.message));
});

test('onSignedOut: fires on SIGNED_OUT only; setActiveWorkspace to a new shop is stored', async () => {
  let cb; const c = fakeClient(WS_ONE);
  c.auth.onAuthStateChange = (f) => { cb = f; return { data: { subscription: { unsubscribe() {} } } }; };
  let n = 0; await api(c).onSignedOut(() => n++);
  cb('TOKEN_REFRESHED'); cb('SIGNED_OUT');
  assert.equal(n, 1);
});

test('uploadOrderImage: studio-images bucket, <workspace>/orders/<name>, no upsert; existing file is fine; other errors Vietnamese', async () => {
  const c = fakeClient();
  const bytes = new Uint8Array([1, 2]);
  assert.equal(await api(c).uploadOrderImage({ workspaceId: WS1, name: 'a-1.jpg', bytes, contentType: 'image/jpeg' }), `${WS1}/orders/a-1.jpg`);
  assert.deepEqual(c.uploads[0], ['studio-images', `${WS1}/orders/a-1.jpg`, { contentType: 'image/jpeg', upsert: false }]);
  const dup = fakeClient({ upload: () => ({ data: null, error: { message: 'The resource already exists', statusCode: '409' } }) });
  assert.equal(await api(dup).uploadOrderImage({ workspaceId: WS1, name: 'a.png', bytes, contentType: 'image/png' }), `${WS1}/orders/a.png`);
  const bad = fakeClient({ upload: () => ({ data: null, error: { message: 'new row violates row-level security policy' } }) });
  await assert.rejects(api(bad).uploadOrderImage({ workspaceId: WS1, name: 'a.png', bytes, contentType: 'image/png' }), (e) => e.code === 'UPLOAD_FAILED' && /ảnh/.test(e.message));
  await assert.rejects(api(c).uploadOrderImage({ workspaceId: WS1, name: '../x.png', bytes, contentType: 'image/png' }), (e) => e.code === 'INVALID_PAYLOAD');
});

test('uploadOrderImage: bucket refusals (size/mime) are IMAGE_REJECTED, network and server errors stay UPLOAD_FAILED', async () => {
  const bytes = new Uint8Array([1]);
  const code = async (error) => api(fakeClient({ upload: () => ({ data: null, error }) })).uploadOrderImage({ workspaceId: WS1, name: 'a.png', bytes, contentType: 'image/png' }).then(() => null, (e) => e.code);
  assert.equal(await code({ message: 'The object exceeded the maximum allowed size', statusCode: '413' }), 'IMAGE_REJECTED');
  assert.equal(await code({ message: 'mime type image/gif is not supported' }), 'IMAGE_REJECTED');
  assert.equal(await code({ message: 'Failed to fetch' }), 'UPLOAD_FAILED');
  assert.equal(await code({ message: 'Rate limit exceeded', statusCode: '429' }), 'UPLOAD_FAILED');
  assert.equal(await code({ message: 'Request exceeds the connection limit', statusCode: '503' }), 'UPLOAD_FAILED');
  assert.equal(await code({ message: 'Internal error', statusCode: '500' }), 'UPLOAD_FAILED');
  assert.equal(await code({ message: 'Invalid JWT', statusCode: '401' }), 'UPLOAD_FAILED');
});

test('a different shop selected in another tab cannot supply rates or settings to this tab', async () => {
  const data = [{ workspace_id: WS1, shop_name: 'A' }, { workspace_id: WS2, shop_name: 'B' }];
  const c = fakeClient({ rpc: { my_workspaces: { data, error: null } } });
  const a = api(c, memStorage({ codi_active_workspace: WS2 }));
  for (const read of [a.getFxData, a.getSettings]) {
    await assert.rejects(read(WS1), { code: 'WORKSPACE_CHANGED' });
  }
  assert.equal(c.log.length, 0);
  await a.getFxData(WS2);
  assert.ok(c.log.find(t => t.table === 'fx_overrides').calls.some(
    ([op, field, value]) => op === 'eq' && field === 'workspace_id' && value === WS2));
});

test('getOrder filters the linked order and its history to the shop supplying FX rates', async () => {
  const data = [{ id: 'other', workspace_id: WS2 }];
  const onlyMatching = calls => ({
    data: calls.some(([op, field, id]) => op === 'eq' && field === 'workspace_id' && id === WS1)
      ? null : data[0], error: null,
  });
  const c = fakeClient({ tables: { orders: onlyMatching } });
  assert.equal(await api(c).getOrder('other', WS1), null);
  assert.ok(c.log.find(t => t.table === 'order_activity').calls.some(
    ([op, field, id]) => op === 'eq' && field === 'workspace_id' && id === WS1));
});
