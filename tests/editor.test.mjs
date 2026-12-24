import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextOrderCode, emptyItem, newOrderForm, orderToForm, computeTotals, validateForm, buildOrderPayload,
  depositSummary, orderActions, parseVnShip, stepAfterTap, historyLine, editorErrorText, shareText, legLabel, bumpOrderCode,
} from '../don-hang-staging/editor.mjs';

const item = (o = {}) => ({ ...emptyItem(), name: 'Áo', unitPrice: '100', qty: '2', shipFee: '10', feeType: 'vnd', feeVal: '5000', ...o });
const form = (o = {}) => ({ ...newOrderForm({ code: 'CD-001', defaultPct: 50, policy: 'P' }), customerName: 'Lan', currency: 'CNY', rate: '3.650', items: [item()], ...o });

test('nextOrderCode continues the highest CD- number, ignores other codes', () => {
  assert.equal(nextOrderCode([]), 'CD-001');
  assert.equal(nextOrderCode(['CD-009', 'cd-012', 'ABC', 'X-99']), 'CD-013');
  assert.equal(nextOrderCode([null, undefined]), 'CD-001');
});

test('computeTotals uses itemSubtotalVnd (vnd fee per qty, pct fee on base) and sums', () => {
  const t = computeTotals([item(), item({ feeType: 'pct', feeVal: '10', qty: '1', unitPrice: '1000', shipFee: '0' })], 3650);
  // item1: base (100*2+10)*3650=766500, profit 5000*2=10000 -> 776500 ; item2: base 3650000, profit 365000 -> 4015000
  assert.deepEqual(t.items.map((i) => i.subtotalVnd), [776500, 4015000]);
  assert.equal(t.salePrice, 4791500);
  assert.equal(t.profit, 375000);
});

test('computeTotals tolerates blank strings and invalid rate (0)', () => {
  const t = computeTotals([emptyItem()], 0);
  assert.equal(t.salePrice, 0);
  assert.equal(t.profit, 0);
});

test('depositSummary: ceil floor on odd totals, amount never below floor, 100% = total', () => {
  assert.deepEqual(depositSummary(1230001, 50), { min: 123001, amount: 615001, remaining: 615000 });
  assert.deepEqual(depositSummary(1230001, 10), { min: 123001, amount: 123001, remaining: 1107000 });
  assert.equal(depositSummary(1000000, 70).amount, 700000);
  assert.equal(depositSummary(1000001, 100).remaining, 0);
  assert.equal(depositSummary(1000, 5).amount, 100); // out-of-range clamps up to 10%
});

test('validateForm: required pieces and Vietnamese messages', () => {
  assert.equal(validateForm(form()), null);
  assert.match(validateForm(form({ orderCode: ' ' })), /mã đơn/i);
  assert.match(validateForm(form({ rate: '' })), /tỷ giá/i);
  assert.match(validateForm(form({ rate: '1,2,3' })), /tỷ giá/i);
  assert.match(validateForm(form({ depositPct: '9' })), /10%/);
  assert.equal(validateForm(form({ depositPct: '10' })), null);
  assert.equal(validateForm(form({ depositPct: '35' })), null);
  assert.match(validateForm(form({ depositPct: '101' })), /100%/);
  assert.match(validateForm(form({ items: [] })), /món/i);
  assert.match(validateForm(form({ items: [item({ unitPrice: '', shipFee: '0', feeVal: '0' })] })), /lớn hơn 0/);
  assert.match(validateForm(form({ items: [item({ qty: '0' })] })), /số lượng/i);
  assert.match(validateForm(form({ items: [item({ unitPrice: '-5' })] })), /âm/);
  assert.match(validateForm(form({ tracking: [{ leg: 'cn', code: '', carrier: 'X' }] })), /mã vận đơn/i);
});

test('validateForm: VND needs no rate typed (forced 1)', () => {
  assert.equal(validateForm(form({ currency: 'VND', rate: '' })), null);
});

test('buildOrderPayload: snake_case, derived money, trimmed text, default item names, drops empty tracking rows', () => {
  const p = buildOrderPayload(form({
    orderCode: ' CD-007 ', customerName: ' Lan ', depositPct: '70',
    items: [item({ name: '  ' }), item({ name: 'Giày', variant: ' đỏ ' })],
    tracking: [{ leg: 'cn', code: ' SF1 ', carrier: ' SF ' }, { leg: 'vn', code: '', carrier: '' }],
  }));
  assert.equal(p.order_code, 'CD-007');
  assert.equal(p.customer_name, 'Lan');
  assert.equal(p.currency, 'CNY');
  assert.equal(p.exchange_rate, 3650);
  assert.equal(p.deposit_pct, 70);
  assert.equal(p.sale_price, 776500 * 2);
  assert.equal(p.profit, 20000);
  assert.equal(p.items[0].name, 'Sản phẩm #1');
  assert.equal(p.items[1].variant, 'đỏ');
  assert.deepEqual(Object.keys(p.items[1]).sort(), ['fee_type', 'fee_val', 'image_path', 'name', 'qty', 'ship_fee', 'subtotal_vnd', 'unit_price', 'variant']);
  assert.equal(p.items[1].subtotal_vnd, 776500);
  assert.deepEqual(p.tracking, [{ leg: 'cn', code: 'SF1', carrier: 'SF', note: null }]);
  assert.ok(!('id' in p) && !('vn_ship' in p) && !('customer_token' in p));
});

test('buildOrderPayload: edit carries id; VND forces rate 1; never sends vn_ship/status/step', () => {
  const p = buildOrderPayload(form({ currency: 'VND', rate: '' }), { id: 'abc' });
  assert.equal(p.id, 'abc');
  assert.equal(p.exchange_rate, 1);
  for (const k of ['vn_ship', 'status', 'tracking_step', 'customer_token', 'rate_locked', 'version']) assert.ok(!(k in p), k);
});

test('buildOrderPayload omits currency/rate/money when the order is locked (so RPC lock rules never trip)', () => {
  const p = buildOrderPayload(form(), { id: 'abc', rateLocked: true, moneyLocked: true });
  for (const k of ['currency', 'exchange_rate', 'sale_price', 'profit', 'deposit_pct', 'items']) assert.ok(!(k in p), k);
  assert.ok('customer_name' in p && 'tracking' in p);
});

test('orderToForm round-trips an RPC order json (rate vi-VN, nulls -> empty strings)', () => {
  const f = orderToForm({
    id: 'o1', order_code: 'CD-1', customer_name: null, customer_phone: '09', eta: null, notes: 'n', policy: 'p', currency: 'JPY',
    exchange_rate: 165.5, deposit_pct: 60, rate_locked: false,
    items: [{ name: 'A', variant: null, qty: 2, unit_price: 100.5, ship_fee: 0, fee_type: 'pct', fee_val: 10 }],
    tracking: [{ leg: 'intl', code: 'X', carrier: null }],
  });
  assert.equal(f.customerName, '');
  assert.equal(f.rate, '165,5');
  assert.equal(f.depositPct, '60');
  assert.deepEqual(f.items[0], { name: 'A', variant: '', qty: '2', unitPrice: '100.5', shipFee: '0', feeType: 'pct', feeVal: '10', imagePath: null, productId: '' });
  assert.deepEqual(f.tracking[0], { leg: 'intl', code: 'X', carrier: '', note: null });
});

test('orderActions by status and payments', () => {
  const base = { status: 'pending', sale_price: 1000, vn_ship: null, payments: [] };
  let a = orderActions(base);
  assert.deepEqual([a.readOnly, a.canConfirmDeposit, a.canConfirmSettlement, a.canComplete, a.canCancel, a.moneyLocked], [false, true, false, false, true, false]);
  a = orderActions({ ...base, status: 'deposited', payments: [{ kind: 'deposit', amount: 500 }] });
  assert.deepEqual([a.canConfirmDeposit, a.canConfirmSettlement, a.canComplete, a.moneyLocked], [false, false, false, true]); // vn_ship null
  a = orderActions({ ...base, status: 'deposited', vn_ship: 30, payments: [{ kind: 'deposit', amount: 500 }] });
  assert.equal(a.canConfirmSettlement, true);
  assert.equal(a.settlementDue, 530);
  a = orderActions({ ...base, status: 'deposited', vn_ship: 30, payments: [{ kind: 'deposit', amount: 500 }, { kind: 'settlement', amount: 530 }] });
  assert.deepEqual([a.canConfirmSettlement, a.canComplete], [false, true]);
  a = orderActions({ ...base, status: 'completed' });
  assert.deepEqual([a.readOnly, a.canCancel, a.canComplete], [true, false, false]);
  assert.equal(orderActions({ ...base, status: 'cancelled' }).readOnly, true);
});

test('parseVnShip: 0 allowed, blank/negative/garbage invalid', () => {
  assert.equal(parseVnShip('0'), 0);
  assert.equal(parseVnShip(' 30.000 '), 30000);
  assert.equal(parseVnShip(''), null);
  assert.equal(parseVnShip('  '), null);
  assert.equal(parseVnShip('-5'), null);
  assert.equal(parseVnShip('abc'), null);
  assert.equal(parseVnShip('1,5'), null);
});

test('stepAfterTap: tapping the current step steps back one (old app behaviour)', () => {
  assert.equal(stepAfterTap(1, 3), 3);
  assert.equal(stepAfterTap(3, 3), 2);
  assert.equal(stepAfterTap(1, 1), 0);
});

test('historyLine: actor, Vietnamese action, time and step detail', () => {
  const now = new Date('2026-12-14T12:00:00');
  assert.equal(historyLine({ actor_label: 'Mai', action: 'created', at: '2026-12-14T09:05:00' }, now), 'Mai tạo đơn 09:05');
  assert.match(historyLine({ actor_label: 'Linh', action: 'step_changed', detail: { from: 2, to: 4, vn_ship: 0 }, at: '2026-12-13T09:05:00' }, now), /^Linh đổi bước \(Đang chuẩn bị \/ Đặt hàng → Đã sẵn sàng \/ Về kho\) 13\/12$/);
  assert.equal(historyLine({ action: 'x', at: null }, now), 'Ai đó cập nhật');
});

test('editorErrorText: ORDER_LOCKED / INVALID_STATE / others in Vietnamese', () => {
  assert.match(editorErrorText({ code: 'ORDER_LOCKED' }), /đã nhận tiền/);
  assert.match(editorErrorText({ code: 'INVALID_STATE' }), /hoàn tất hoặc đã hủy/);
  assert.match(editorErrorText({ code: 'RATE_LOCKED' }), /Tỷ giá/);
  assert.match(editorErrorText({ code: 'INVALID_IMAGE_PATH' }), /ảnh/);
  assert.equal(editorErrorText({ code: 'X', message: 'Lỗi gì đó' }), 'Lỗi gì đó');
  assert.match(editorErrorText(null), /Có lỗi/);
});

test('shareText follows the agreed wording and falls back to "bạn"', () => {
  assert.equal(shareText({ customerName: 'Lan', orderCode: 'CD-001', url: 'https://x/Codi/don/#T' }), 'Chào Lan, shop gửi link theo dõi đơn CD-001: https://x/Codi/don/#T');
  assert.match(shareText({ customerName: ' ', orderCode: 'A', url: 'u' }), /^Chào bạn, /);
});

test('legLabel', () => {
  assert.equal(legLabel('cn'), 'Trung Quốc');
  assert.equal(legLabel('intl'), 'Quốc tế');
  assert.equal(legLabel('vn'), 'Nội địa VN');
});

test('image_path and tracking note survive orderToForm -> buildOrderPayload unchanged (no data wiped)', () => {
  const f = orderToForm({
    order_code: 'CD-1', currency: 'VND', exchange_rate: 1, deposit_pct: 50,
    items: [{ name: 'A', qty: 1, unit_price: 1000, ship_fee: 0, fee_type: 'vnd', fee_val: 0, image_path: 'ws/o/a.jpg' }],
    tracking: [{ leg: 'cn', code: 'SF1', carrier: 'SF', note: 'gọi trước' }],
  });
  const p = buildOrderPayload(f);
  assert.equal(p.items[0].image_path, 'ws/o/a.jpg');
  assert.equal(p.tracking[0].note, 'gọi trước');
  assert.equal(buildOrderPayload({ ...f, items: [emptyItem(), { ...emptyItem(), unitPrice: '5' }] }).items[0].image_path, null);
});

test('validateForm skips item/money/rate/pct checks when money is locked (legacy orders can still save customer info)', () => {
  const legacy = form({ items: [], rate: '', depositPct: '', currency: 'XYZ' });
  assert.ok(validateForm(legacy));
  assert.equal(validateForm(legacy, { moneyLocked: true }), null);
  assert.match(validateForm({ ...legacy, orderCode: '' }, { moneyLocked: true }), /mã đơn/i);
  assert.match(validateForm({ ...legacy, tracking: [{ leg: 'cn', code: '', carrier: '' }] }, { moneyLocked: true }), /mã vận đơn/i);
});

test('validateForm with rateLocked skips only the rate check', () => {
  assert.equal(validateForm(form({ rate: '' }), { rateLocked: true }), null);
  assert.match(validateForm(form({ rate: '', depositPct: '5' }), { rateLocked: true }), /10%/);
});

test('bumpOrderCode: +1 of the conflicting CD number, null for other formats', () => {
  assert.equal(bumpOrderCode('CD-004'), 'CD-005');
  assert.equal(bumpOrderCode('cd-1099'), 'CD-1100');
  assert.equal(bumpOrderCode('ABC'), null);
});

test('editorErrorText: ORDER_LOCKED while changing vn_ship after settlement has its own message', () => {
  assert.match(editorErrorText({ code: 'ORDER_LOCKED' }, { shipLocked: true }), /Phí ship đã khóa vì đơn đã tất toán/);
  assert.match(editorErrorText({ code: 'ORDER_LOCKED' }), /đã nhận tiền/);
});

test('Orders page does not clamp the shown deposit percent to the old 50% floor', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../don-hang-staging/index.html', import.meta.url), 'utf8');
  assert.ok(!/Math\.max\(50\b/.test(html), 'a 50 clamp is back in index.html');
  assert.match(html, /sum-pct'\)\.textContent = String\(Math\.min\(100, Math\.max\(MIN_DEPOSIT_PCT/);
});

test('order source: form round trip, payload shape, and money-locked orders still carry it', async () => {
  const { sourcePayload } = await import('../don-hang-staging/editor.mjs');
  const f = orderToForm({ currency: 'VND', source_kind: 'post', source_post_id: 'p1', source_channel: 'IG', items: [{ name: 'A', product_id: 'k1' }, { name: 'B' }] });
  assert.equal(f.source, 'post:p1');
  const want = { kind: 'post', post_id: 'p1', channel: 'IG', products: ['k1', null] };
  assert.deepEqual(sourcePayload(f), want);
  assert.deepEqual(buildOrderPayload(f, { id: 'x', moneyLocked: true, rateLocked: true }).source, want);
  assert.deepEqual(sourcePayload({ ...f, source: 'other' }), { kind: 'other', post_id: null, channel: null, products: ['k1', null] });
  assert.equal(sourcePayload({ ...f, source: '' }).kind, null);
});

test('settleSource fills the only channel and product, drops a channel the post did not use; splitPosts puts matches first', async () => {
  const { settleSource, splitPosts } = await import('../don-hang-staging/editor.mjs');
  const posts = [{ id: 'a', channels: ['FB'], product_ids: ['k1'] }, { id: 'b', channels: ['FB', 'IG'], product_ids: ['k1', 'k2'] }];
  const one = settleSource({ source: 'post:a', sourceChannel: 'IG', items: [item({ productId: '' })] }, posts);
  assert.equal(one.sourceChannel, 'FB'); assert.equal(one.items[0].productId, 'k1');
  const two = settleSource({ source: 'post:b', sourceChannel: 'Threads', items: [item({ productId: '' })] }, posts);
  assert.equal(two.sourceChannel, ''); assert.equal(two.items[0].productId, '');
  assert.equal(settleSource({ source: 'post:a', sourceChannel: '', items: [item({ productId: 'k9' })] }, posts).items[0].productId, 'k9');
  assert.equal(settleSource({ source: 'other', sourceChannel: 'FB', items: [] }, posts).sourceChannel, '');
  assert.deepEqual(splitPosts({ items: [{ productId: 'k2' }] }, posts).match.map((p) => p.id), ['b']);
});
