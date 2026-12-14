import test from 'node:test';
import assert from 'node:assert/strict';
import {
  esc, statusLabel, stepLabel, actionLabel, formatVnd, formatWhen, activityLine,
  orderCardHtml, reportCardHtml, shortfallMessage, STATUS_CHIPS, parseMoneyInput, parseRateInput, formatRateInput,
} from '../don-hang-staging/view.mjs';

test('statusLabel maps the four statuses, unknown passes through escaped-safe text', () => {
  assert.equal(statusLabel('pending'), 'Chờ cọc');
  assert.equal(statusLabel('deposited'), 'Đã cọc');
  assert.equal(statusLabel('completed'), 'Hoàn tất');
  assert.equal(statusLabel('cancelled'), 'Đã hủy');
  assert.equal(statusLabel('zzz'), 'zzz');
});

test('STATUS_CHIPS: Tất cả + four statuses', () => {
  assert.deepEqual(STATUS_CHIPS.map((c) => c.label), ['Tất cả', 'Chờ cọc', 'Đã cọc', 'Hoàn tất', 'Đã hủy']);
  assert.deepEqual(STATUS_CHIPS.map((c) => c.status), [null, 'pending', 'deposited', 'completed', 'cancelled']);
});

test('stepLabel 0-4 uses the old app wording', () => {
  assert.equal(stepLabel(0), 'Đã chốt');
  assert.equal(stepLabel(1), 'Đã xác nhận');
  assert.equal(stepLabel(2), 'Đang chuẩn bị / Đặt hàng');
  assert.equal(stepLabel(3), 'Đang giao / Vận chuyển');
  assert.equal(stepLabel(4), 'Đã sẵn sàng / Về kho');
  assert.equal(stepLabel(null), 'Đã chốt');
});

test('actionLabel maps every action code', () => {
  const m = {
    created: 'tạo đơn', edited: 'sửa đơn', deposit_confirmed: 'xác nhận cọc', step_changed: 'đổi bước',
    settlement_confirmed: 'xác nhận tất toán', completed: 'hoàn tất', cancelled: 'hủy đơn',
    link_rotated: 'đổi link khách', report_dismissed: 'bỏ báo chuyển khoản', deposit_pct_chosen: 'khách chọn mức cọc',
  };
  for (const [k, v] of Object.entries(m)) assert.equal(actionLabel(k), v);
  assert.equal(actionLabel('weird'), 'cập nhật');
});

test('formatVnd: vi-VN grouping with đ, rounds, tolerates bad input', () => {
  assert.equal(formatVnd(1230001), '1.230.001đ');
  assert.equal(formatVnd(0), '0đ');
  assert.equal(formatVnd(1234.6), '1.235đ');
  assert.equal(formatVnd(null), '0đ');
  assert.equal(formatVnd('abc'), '0đ');
  assert.equal(formatVnd(-50000), '-50.000đ');
});

test('formatWhen: HH:mm same day, dd/MM otherwise', () => {
  const now = new Date(2026, 11, 14, 18, 0);
  assert.equal(formatWhen(new Date(2026, 11, 14, 9, 5).toISOString(), now), '09:05');
  assert.equal(formatWhen(new Date(2026, 11, 13, 23, 59).toISOString(), now), '13/12');
  assert.equal(formatWhen(new Date(2026, 0, 3, 8, 0).toISOString(), now), '03/01');
  assert.equal(formatWhen('not a date', now), '');
  assert.equal(formatWhen(null, now), '');
});

test('activityLine: actor + action + time; missing parts degrade', () => {
  const now = new Date(2026, 11, 14, 18, 0);
  const at = new Date(2026, 11, 14, 9, 5).toISOString();
  assert.equal(activityLine({ actor_label: 'Mai', action: 'deposit_confirmed', at }, now), 'Mai xác nhận cọc 09:05');
  assert.equal(activityLine({ actor_label: null, action: 'created', at }, now), 'Ai đó tạo đơn 09:05');
  assert.equal(activityLine(null, now), '');
});

const NOW = new Date(2026, 11, 14, 18, 0);
const order = {
  id: 'o1', order_code: 'CD-001', customer_name: 'Lan', sale_price: 1500000, status: 'deposited', tracking_step: 2,
  last_activity: { actor_label: 'Mai', action: 'step_changed', at: new Date(2026, 11, 13, 10, 0).toISOString() },
};

test('orderCardHtml: shows code, name, total, step, badge, activity, link to editor', () => {
  const h = orderCardHtml(order, NOW);
  assert.match(h, /href="#\/don\/o1"/);
  assert.match(h, /CD-001/);
  assert.match(h, /Lan/);
  assert.match(h, /1\.500\.000đ/);
  assert.match(h, /Đang chuẩn bị \/ Đặt hàng/);
  assert.match(h, /Đã cọc/);
  assert.match(h, /Mai đổi bước 13\/12/);
});

test('orderCardHtml escapes hostile customer name, code and id (XSS)', () => {
  const evil = { ...order, id: '"><script>x</script>', order_code: '<b>C</b>', customer_name: '<img src=x onerror=alert(1)>',
    last_activity: { actor_label: '<svg onload=1>', action: 'created', at: order.last_activity.at } };
  const h = orderCardHtml(evil, NOW);
  assert.ok(!h.includes('<img'), h);
  assert.ok(!h.includes('<script'), h);
  assert.ok(!h.includes('<svg'), h);
  assert.ok(!h.includes('<b>'), h);
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!/href="#\/don\/"/.test(h));
  assert.match(h, /href="#\/don\/&quot;&gt;&lt;script&gt;/);
});

test('reportCardHtml: customer, code, amount, kind, two buttons; escapes', () => {
  const r = { id: 'r1', kind: 'deposit', amount: 750000, order: { id: 'o1', order_code: 'CD-001', customer_name: '<img onerror=1>', version: 3 } };
  const h = reportCardHtml(r);
  assert.match(h, /750\.000đ/);
  assert.match(h, /Cọc/);
  assert.match(h, /data-act="received"/);
  assert.match(h, /data-act="not-seen"/);
  assert.match(h, /Đã nhận tiền/);
  assert.match(h, /Chưa thấy/);
  assert.ok(!h.includes('<img'));
  assert.match(reportCardHtml({ ...r, kind: 'settlement' }), /Tất toán/);
});

test('shortfallMessage: floor and settlement texts include shortfall and order code', () => {
  const f = shortfallMessage({ kind: 'deposit', shortBy: 15000, orderCode: 'CD-001', customerName: 'Lan' });
  assert.match(f, /15\.000đ/);
  assert.match(f, /CD-001/);
  assert.match(f, /Lan/);
  const s = shortfallMessage({ kind: 'settlement', shortBy: 20000, orderCode: 'CD-002', customerName: '' });
  assert.match(s, /20\.000đ/);
  assert.match(s, /CD-002/);
  assert.match(s, /tất toán/i);
});

test('parseMoneyInput: digits only, dots/spaces ignored, blank is NaN', () => {
  assert.equal(parseMoneyInput('1.230.001'), 1230001);
  assert.equal(parseMoneyInput(' 750 000đ '), 750000);
  assert.ok(Number.isNaN(parseMoneyInput('')));
  assert.ok(Number.isNaN(parseMoneyInput('abc')));
});

test('esc escapes the five HTML-significant characters', () => {
  assert.equal(esc(`<a href="x" t='y'>&</a>`), '&lt;a href=&quot;x&quot; t=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(5), '5');
});

test('parseRateInput: vi-VN rate parsing', () => {
  assert.equal(parseRateInput('25.400'), 25400);
  assert.equal(parseRateInput('25.400,5'), 25400.5);
  assert.equal(parseRateInput('0,15'), 0.15);
  assert.equal(parseRateInput('25400'), 25400);
  for (const bad of ['abc', '', '1,2,3', '0', '0,0', '1.2', '-5', null]) assert.equal(parseRateInput(bad), null, String(bad));
});

test('parseMoneyInput rejects a decimal comma', () => {
  assert.ok(Number.isNaN(parseMoneyInput('615.000,00')));
});

test('formatRateInput round-trips through parseRateInput', () => {
  for (const x of [0.15, 165.5, 3650, 25400.5, 0.000123]) assert.equal(parseRateInput(formatRateInput(x)), x, String(x));
  assert.equal(formatRateInput(0.15), '0,15');
  assert.equal(formatRateInput(3650), '3650');
});
