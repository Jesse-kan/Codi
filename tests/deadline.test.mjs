import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDueShort, daysBetween, todayVn, deadlineInfo, checkRowHtml, orderCardHtml } from '../don-hang-staging/view.mjs';
import { newOrderForm, orderToForm, buildOrderPayload, validateForm, dueDateOf, dueHint, editorErrorText, DEFAULT_LEAD_DAYS } from '../don-hang-staging/editor.mjs';
import { toApiError, createOrdersApi } from '../don-hang-staging/orders-api.mjs';

const T = '2026-12-16';

test('todayVn: Vietnam date regardless of the device zone', () => {
  assert.equal(todayVn(new Date('2026-12-15T17:30:00Z')), '2026-12-16'); // 00:30 in Vietnam
  assert.equal(todayVn(new Date('2026-12-15T16:59:00Z')), '2026-12-15');
});

test('daysBetween and formatDueShort work on date-only strings', () => {
  assert.equal(daysBetween('2026-12-16', '2026-12-25'), 9);
  assert.equal(daysBetween('2026-12-26', '2026-12-25'), -1);
  assert.equal(daysBetween('2026-12-31', '2027-01-02'), 2);
  assert.equal(daysBetween('', '2026-12-25'), null);
  assert.equal(formatDueShort('2026-12-25'), '25/12');
  assert.equal(formatDueShort(null), '');
});

test('deadlineInfo: late, due today, soon, ok, none, and orders that need no deadline line', () => {
  const o = (due, extra = {}) => ({ status: 'deposited', tracking_step: 1, due_date: due, ...extra });
  assert.deepEqual(deadlineInfo(o('2026-12-25'), '2026-12-26'), { text: 'Dự kiến 25/12 · trễ 1 ngày', tone: 'late' });
  assert.deepEqual(deadlineInfo(o('2026-12-25'), '2026-12-25'), { text: 'Dự kiến 25/12 · đến hạn hôm nay', tone: 'soon' });
  assert.deepEqual(deadlineInfo(o('2026-12-25'), '2026-12-23'), { text: 'Dự kiến 25/12 · còn 2 ngày', tone: 'soon' });
  assert.deepEqual(deadlineInfo(o('2026-12-25'), '2026-12-22'), { text: 'Dự kiến 25/12 · còn 3 ngày', tone: 'ok' });
  assert.deepEqual(deadlineInfo(o(null), T), { text: 'Chưa đặt hạn', tone: 'none' });
  assert.equal(deadlineInfo(o('2026-12-25', { tracking_step: 4 }), T), null);
  for (const status of ['completed', 'cancelled']) assert.equal(deadlineInfo(o('2026-12-25', { status }), T), null);
  assert.equal(deadlineInfo(null, T), null);
});

test('orderCardHtml shows the deadline line and escapes nothing unsafe', () => {
  const html = orderCardHtml({ id: 'a', order_code: 'CD-1', status: 'pending', tracking_step: 0, sale_price: 1000, customer_name: '<b>x</b>', due_date: '2020-01-01' }, new Date('2026-12-16T05:00:00Z'));
  assert.match(html, /class="due due-late"/);
  assert.match(html, /trễ \d+ ngày/);
  assert.ok(!html.includes('<b>x</b>'));
  const done = orderCardHtml({ id: 'a', order_code: 'CD-1', status: 'completed', tracking_step: 4, sale_price: 1, due_date: '2020-01-01' });
  assert.ok(!done.includes('class="due'));
});

test('checkRowHtml: overdue and soon wording, escaped', () => {
  const base = { id: 'i1', order_code: 'CD-9', customer_name: '<script>', status: 'deposited', tracking_step: 2, due_date: '2026-12-25' };
  const late = checkRowHtml({ ...base, state: 'overdue', days_late: 3, days_left: 0 });
  assert.match(late, /check-late/); assert.match(late, /Trễ 3 ngày \(hạn 25\/12\)/); assert.ok(!late.includes('<script>'));
  assert.match(checkRowHtml({ ...base, state: 'soon', days_late: 0, days_left: 0 }), /Đến hạn hôm nay \(25\/12\)/);
  assert.match(checkRowHtml({ ...base, state: 'soon', days_late: 0, days_left: 2 }), /Còn 2 ngày \(hạn 25\/12\)/);
});

test('new order form defaults: ordered today, 9 days', () => {
  const f = newOrderForm({ code: 'CD-1', today: T });
  assert.equal(f.orderedAt, T); assert.equal(f.leadDays, String(DEFAULT_LEAD_DAYS)); assert.equal(DEFAULT_LEAD_DAYS, 9);
  assert.equal(dueDateOf(f), '2026-12-25');
  assert.equal(dueHint(f), 'Dự kiến về 25/12/2026');
});

test('dueDateOf crosses month and year ends; blank or garbage gives null', () => {
  assert.equal(dueDateOf({ orderedAt: '2026-12-30', leadDays: '5' }), '2027-01-04');
  assert.equal(dueDateOf({ orderedAt: '2026-12-16', leadDays: '' }), null);
  assert.equal(dueDateOf({ orderedAt: '2026-12-16', leadDays: '9.5' }), null);
  assert.equal(dueDateOf({ orderedAt: '', leadDays: '9' }), null);
  assert.match(dueHint({ orderedAt: T, leadDays: '' }), /Chưa đặt hạn/);
});

test('orderToForm: old order without a deadline gives an empty lead days', () => {
  const f = orderToForm({ order_code: 'CD-1', ordered_at: '2026-12-10', lead_days: null, items: [], tracking: [] });
  assert.equal(f.orderedAt, '2026-12-10'); assert.equal(f.leadDays, '');
  assert.equal(orderToForm({ order_code: 'CD-1', ordered_at: '2026-12-10', lead_days: 14 }).leadDays, '14');
});

test('buildOrderPayload sends ordered_at and lead_days (null when blank), also when the money is locked', () => {
  const f = { ...newOrderForm({ code: 'CD-1', today: T, currency: 'VND', rate: '1' }) };
  f.items[0].unitPrice = '1000';
  let p = buildOrderPayload(f, {});
  assert.equal(p.ordered_at, T); assert.equal(p.lead_days, 9);
  p = buildOrderPayload({ ...f, leadDays: '' }, { id: 'x', moneyLocked: true, rateLocked: true });
  assert.equal(p.lead_days, null); assert.equal(p.ordered_at, T); assert.ok(!('items' in p));
});

test('validateForm: lead days 1..120 or blank, ordered date valid and not in the future', () => {
  const ok = () => { const f = newOrderForm({ code: 'CD-1', currency: 'VND', rate: '1' }); f.items[0].unitPrice = '1000'; return f; };
  assert.equal(validateForm(ok()), null);
  for (const v of ['0', '121', '-1', '9.5', 'abc']) assert.match(validateForm({ ...ok(), leadDays: v }), /từ 1 đến 120/, v);
  assert.equal(validateForm({ ...ok(), leadDays: '' }), null);
  assert.equal(validateForm({ ...ok(), leadDays: '120' }), null);
  assert.match(validateForm({ ...ok(), orderedAt: '' }), /ngày đặt/i);
  assert.match(validateForm({ ...ok(), orderedAt: '2999-01-01' }), /tương lai/);
  assert.equal(validateForm({ ...ok(), orderedAt: '2020-01-01' }), null);
});

test('server error codes get Vietnamese messages', () => {
  assert.match(editorErrorText({ code: 'INVALID_LEAD_DAYS' }), /1 đến 120/);
  assert.match(editorErrorText({ code: 'INVALID_ORDERED_AT' }), /Ngày đặt hàng/);
  assert.match(toApiError({ message: 'INVALID_LEAD_DAYS' }).message, /1 đến 120/);
  assert.match(toApiError({ message: 'INVALID_ORDERED_AT' }).message, /Ngày đặt hàng/);
});

test('listOrdersToCheck calls the RPC with the active shop and maps the result', async () => {
  const WS = '11111111-0000-0000-0000-000000000001';
  const calls = [];
  const client = {
    async rpc(name, params) {
      calls.push([name, params]);
      if (name === 'my_workspaces') return { data: [{ workspace_id: WS, shop_name: 'A' }], error: null };
      return { data: { today: T, items: [{ id: 'i', order_code: 'CD-1', state: 'overdue' }], no_deadline: 4 }, error: null };
    },
  };
  const store = new Map();
  const api = createOrdersApi({ client, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } });
  const r = await api.listOrdersToCheck();
  assert.deepEqual(r, { today: T, items: [{ id: 'i', order_code: 'CD-1', state: 'overdue' }], noDeadline: 4 });
  assert.deepEqual(calls.find((c) => c[0] === 'orders_to_check'), ['orders_to_check', { p_workspace: WS }]);
});
