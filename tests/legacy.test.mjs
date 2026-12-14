import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyToImport, parseLegacyText, parseLegacyStorage, prepareImages, MAX_IMAGE_BYTES, importSummary, serverWarningText, skippedReasonText } from '../shared/legacy.mjs';

const item = (o = {}) => ({ name: 'Áo', variant: 'M', qty: 2, unitPrice: 100, subtotalVnd: 730000, image: '', ...o });
const normal = () => ({
  id: 'ord_1', orderCode: 'CD-001', customerName: 'Lan', customerPhone: '0901234567', eta: '7 ngày', notes: 'ghi chú', policy: 'Cọc 50%',
  currency: 'CNY', exchangeRate: 3650, salePrice: 1000000, depositPct: 60, depositAmount: 600000, remainingAmount: 400000, vnShip: 0, profit: 50000,
  status: 'deposited', trackingStep: 2, createdAt: '2026-01-01T00:00:00Z', items: [item({ subtotalVnd: 1000000 })],
});
const by = (r, code) => r.orders.find((o) => o.order_code === code);

test('normal order round-trips money, status and maps to snake_case', () => {
  const r = legacyToImport([normal()], {});
  assert.equal(r.orders.length, 1);
  assert.deepEqual(r.warnings, []);
  const o = r.orders[0];
  assert.equal(o.legacy_id, 'ord_1');
  assert.equal(o.order_code, 'CD-001');
  assert.equal(o.customer_name, 'Lan');
  assert.equal(o.customer_phone, '0901234567');
  assert.equal(o.sale_price, 1000000);
  assert.equal(o.deposit_amount, 600000);
  assert.equal(o.deposit_pct, 60);
  assert.equal(o.status, 'deposited');
  assert.equal(o.tracking_step, 2);
  assert.equal(o.vn_ship, 0);
  assert.equal(o.exchange_rate, 3650);
  assert.equal(o.currency, 'CNY');
  assert.equal(o.items[0].unit_price, 100);
  assert.equal(o.items[0].subtotal_vnd, 1000000);
  assert.equal(o.items[0].qty, 2);
  assert.ok(!('depositPct' in o) && !('salePrice' in o));
});

test('Review Focus 1: 5 odd orders -> 5 import orders, defaults and one warning per fix', () => {
  const o1 = normal();
  const o2 = { id: 'ord_2', orderCode: 'CD-002', customerName: 'Hà', currency: 'VND', exchangeRate: 0, salePrice: 500000, status: 'pending', trackingStep: 0 }; // no items, no depositPct, rate 0
  const o3 = { id: 'ord_3', orderCode: 'CD-003', currency: 'XYZ', exchangeRate: 7, salePrice: 100000, depositPct: 50, status: 'pending', items: [item()] }; // unknown currency
  const o4 = { ...normal(), id: 'ord_4', orderCode: 'CD-004', exchangeRate: 0, depositPct: 20, status: 'pending', depositAmount: 300000 }; // CNY rate 0, pct 20
  const o5 = { ...normal(), id: 'ord_5', orderCode: 'CD-001' }; // duplicate code
  const r = legacyToImport([o1, o2, o3, o4, o5], {}, { autoRates: { CNY: 3600 } });
  assert.equal(r.orders.length, 5);
  assert.deepEqual(r.orders.map((o) => o.legacy_id), ['ord_1', 'ord_2', 'ord_3', 'ord_4', 'ord_5']);

  const a2 = by(r, 'CD-002');
  assert.equal(a2.deposit_pct, 50);
  assert.equal(a2.exchange_rate, 1);
  assert.deepEqual(a2.items, [{ name: 'Đơn cũ', qty: 1, unit_price: 500000, subtotal_vnd: 500000 }]);
  assert.equal(a2.status, 'pending');

  const a3 = by(r, 'CD-003');
  assert.equal(a3.currency, 'XYZ');
  assert.equal(a3.exchange_rate, 7);

  const a4 = by(r, 'CD-004');
  assert.equal(a4.exchange_rate, 3600);
  assert.equal(a4.deposit_pct, 50);

  assert.equal(r.orders[4].order_code, 'CD-001-2');
  assert.equal(r.orders[0].order_code, 'CD-001');

  const count = (re) => r.warnings.filter((w) => re.test(w)).length;
  assert.equal(count(/CD-002.*cọc/i), 1);        // depositPct missing
  assert.equal(count(/CD-002.*không có sản phẩm/i), 1);
  assert.equal(count(/CD-002.*tỷ giá/i), 1);      // VND rate 0 -> 1
  assert.equal(count(/CD-003.*XYZ/), 1);
  assert.equal(count(/CD-004.*tỷ giá/i), 1);
  assert.equal(count(/CD-004.*20/), 1);           // clamp
  assert.equal(count(/CD-001-2/), 1);             // duplicate code
  assert.equal(r.warnings.length, 7);
  for (const w of r.warnings) assert.equal(typeof w, 'string');
});

test('duplicate codes get -2, -3 and never collide with another real code', () => {
  const mk = (id, code) => ({ id, orderCode: code, salePrice: 1000, items: [item({ subtotalVnd: 1000 })], depositPct: 50 });
  const r = legacyToImport([mk('a', 'X'), mk('b', 'X'), mk('c', 'X'), mk('d', 'X-2')], {});
  assert.deepEqual(r.orders.map((o) => o.order_code), ['X', 'X-3', 'X-4', 'X-2']);
  assert.equal(new Set(r.orders.map((o) => o.order_code)).size, 4);
});

test('exchangeRate <= 0 for a non-VND currency with no auto rate: omitted and warned, never 0', () => {
  const r = legacyToImport([{ ...normal(), exchangeRate: -5 }], {});
  assert.ok(!('exchange_rate' in r.orders[0]) || r.orders[0].exchange_rate == null);
  assert.equal(r.warnings.filter((w) => /tỷ giá/i.test(w)).length, 1);
});

test('missing currency defaults to VND with a warning', () => {
  const r = legacyToImport([{ id: 'x', orderCode: 'A', salePrice: 1000, depositPct: 50, status: 'pending', items: [item({ subtotalVnd: 1000 })] }], {});
  assert.equal(r.orders[0].currency, 'VND');
  assert.equal(r.orders[0].exchange_rate, 1);
  assert.equal(r.warnings.filter((w) => /loại tiền/i.test(w)).length, 1);
});

test('deposit below the 50% floor: rounding artefact is lifted to the floor, a real shortfall downgrades to pending (never a payment below 50%)', () => {
  const mk = (id, sale, dep) => ({ id, orderCode: id, currency: 'VND', exchangeRate: 1, salePrice: sale, depositPct: 50, depositAmount: dep, status: 'deposited', items: [item({ subtotalVnd: sale })] });
  const r = legacyToImport([mk('r1', 1230001, 615000), mk('r2', 1000000, 100000), mk('r3', 1000000, 500000)], {});
  assert.equal(by(r, 'r1').deposit_amount, 615001);     // ceil(1230001 / 2)
  assert.equal(by(r, 'r1').status, 'deposited');
  assert.equal(by(r, 'r2').status, 'pending');
  assert.ok(!('deposit_amount' in by(r, 'r2')));
  assert.equal(by(r, 'r3').deposit_amount, 500000);     // exactly the floor
  assert.equal(by(r, 'r3').status, 'deposited');
  assert.equal(r.warnings.filter((w) => /r1/.test(w)).length, 1);
  assert.equal(r.warnings.filter((w) => /r2/.test(w)).length, 1);
  assert.equal(r.warnings.filter((w) => /r3/.test(w)).length, 0);
});

test('deposit amount above the sale price downgrades to pending with a warning', () => {
  const r = legacyToImport([{ id: 'h', orderCode: 'H', currency: 'VND', exchangeRate: 1, salePrice: 1000, depositPct: 50, depositAmount: 5000, status: 'deposited', items: [item({ subtotalVnd: 1000 })] }], {});
  assert.equal(r.orders[0].status, 'pending');
  assert.equal(r.warnings.filter((w) => /vượt/.test(w)).length, 1);
});

test('pending orders do not carry the quoted deposit (no noisy server warning)', () => {
  const r = legacyToImport([{ ...normal(), status: 'pending' }], {});
  assert.ok(!('deposit_amount' in r.orders[0]));
  assert.deepEqual(r.warnings, []);
});

test('completed order: settlement = sale - deposit + vnShip', () => {
  const r = legacyToImport([{ ...normal(), status: 'completed', trackingStep: 4, vnShip: 30000 }], {});
  assert.equal(r.orders[0].status, 'completed');
  assert.equal(r.orders[0].settlement_amount, 430000);
  assert.equal(r.orders[0].vn_ship, 30000);
});

test('unknown status becomes pending with a warning; bad tracking step is clamped', () => {
  const r = legacyToImport([{ ...normal(), status: 'weird', trackingStep: 9, depositAmount: 0 }], {});
  assert.equal(r.orders[0].status, 'pending');
  assert.equal(r.orders[0].tracking_step, 4);
  assert.ok(r.warnings.length >= 2);
});

test('odd numbers: strings, NaN, negatives and huge qty never leak through', () => {
  const r = legacyToImport([{ id: 'n', orderCode: 'N', currency: 'VND', exchangeRate: '1', salePrice: '250000', depositPct: '50', depositAmount: '125000', status: 'deposited', vnShip: -5,
    items: [{ name: null, qty: 'abc', unitPrice: -3, subtotalVnd: 'x' }, item({ qty: 0 })] }], {});
  const o = r.orders[0];
  assert.equal(o.sale_price, 250000);
  assert.equal(o.deposit_amount, 125000);
  assert.equal(o.vn_ship, 0);
  for (const it of o.items) {
    assert.ok(it.qty >= 1 && Number.isInteger(it.qty));
    assert.ok(it.unit_price >= 0 && it.subtotal_vnd >= 0);
    assert.equal(typeof it.name, 'string');
  }
});

test('items without images carry no image fields; items with images keep the data url for the uploader only', () => {
  const dataUrl = 'data:image/jpeg;base64,/9j/4AAQ';
  const r = legacyToImport([{ ...normal(), items: [item({ image: '' }), item({ image: dataUrl })] }], {});
  assert.ok(!('image' in r.orders[0].items[0]) && !('image_path' in r.orders[0].items[0]));
  assert.equal(r.orders[0].items[1].image, dataUrl);
});

test('missing id/orderCode get a stable fallback and a warning; non-objects are skipped with a warning', () => {
  const r = legacyToImport([{ salePrice: 1000, items: [item({ subtotalVnd: 1000 })] }, null, 'x', 42, [], { id: 'k' }], {});
  assert.equal(r.orders.length, 2);
  assert.ok(r.orders[0].legacy_id && r.orders[0].order_code);
  assert.ok(r.warnings.filter((w) => /bỏ qua/i.test(w)).length >= 4);
  const again = legacyToImport([{ salePrice: 1000, items: [item({ subtotalVnd: 1000 })] }], {});
  assert.equal(again.orders[0].legacy_id, r.orders[0].legacy_id);
});

test('not an array: empty result with a warning', () => {
  for (const bad of [null, undefined, {}, 'x', 5]) {
    const r = legacyToImport(bad, {});
    assert.deepEqual(r.orders, []);
    assert.equal(r.warnings.length, 1);
  }
});

test('huge arrays: 5000 orders stay fast, warnings are capped', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ id: `o${i}`, orderCode: 'SAME', currency: 'VND', exchangeRate: 1, salePrice: 1000 }));
  const t = Date.now();
  const r = legacyToImport(many, {});
  assert.ok(Date.now() - t < 5000);
  assert.equal(r.orders.length, 5000);
  assert.equal(new Set(r.orders.map((o) => o.order_code)).size, 5000);
  assert.ok(r.warnings.length <= 301);
  assert.match(r.warnings.at(-1), /cảnh báo khác/);
});

test('settings: maps to shop_settings keys, drops empty values and ignores junk', () => {
  const r = legacyToImport([], { shopName: ' Shop Mai ', shopPhone: '0909', bankId: 'MB', bankNumber: '123456789', bankOwner: 'NGUYEN A', depositPolicy: 'Cọc 50%', rates: { USD: 1 }, webhookUrl: 'https://x' });
  assert.deepEqual(r.settings, { shop_name: 'Shop Mai', shop_phone: '0909', bank_id: 'MB', bank_number: '123456789', bank_owner: 'NGUYEN A', deposit_policy: 'Cọc 50%' });
  assert.deepEqual(legacyToImport([], null).settings, {});
  assert.deepEqual(legacyToImport([], { shopName: '', bankNumber: 5 }).settings, {});
});

test('parseLegacyText: backup file, bare array, malformed JSON, wrong shape', () => {
  const backup = JSON.stringify({ app: 'Codi', version: 1, settings: { shopName: 'S' }, orders: [normal()] });
  let p = parseLegacyText(backup);
  assert.equal(p.orders.length, 1); assert.equal(p.settings.shopName, 'S'); assert.equal(p.error, undefined);
  p = parseLegacyText(JSON.stringify([normal()]));
  assert.equal(p.orders.length, 1);
  for (const bad of ['', '   ', '{not json', '[1,2', 'null', '"str"', '{"app":"Codi"}', JSON.stringify({ orders: 'x' }), '{"a":1}']) {
    const q = parseLegacyText(bad);
    assert.ok(q.error, `expected error for ${JSON.stringify(bad)}`);
    assert.match(q.error, /[ạảàáãăâêôơưđ]|file|đơn/i);
    assert.deepEqual(q.orders, []);
  }
  assert.ok(parseLegacyText(undefined).error);
  assert.ok(parseLegacyText(JSON.stringify({ app: 'Codi', orders: [] })).error === undefined);
});

test('prepareImages: uploads data urls, replaces with image_path, skips >5MB and bad urls with warnings', async () => {
  const b64 = (n) => Buffer.alloc(n, 1).toString('base64');
  const small = `data:image/jpeg;base64,${b64(1000)}`;
  const png = `data:image/png;base64,${b64(10)}`;
  const big = `data:image/jpeg;base64,${b64(MAX_IMAGE_BYTES + 10)}`;
  const orders = [{ legacy_id: 'o/1', order_code: 'A', items: [
    { name: 'a', image: small }, { name: 'b' }, { name: 'c', image: big }, { name: 'd', image: 'https://x/y.jpg' }, { name: 'e', image: 'data:text/html;base64,AAAA' }, { name: 'f', image: png }, { name: 'g', image: 'data:image/jpeg;base64,@@@' },
  ] }];
  const uploaded = [];
  const r = await prepareImages(orders, { upload: async (u) => { uploaded.push(u); return `ws/orders/${u.name}`; } });
  assert.equal(uploaded.length, 2);
  assert.match(uploaded[0].name, /^[A-Za-z0-9._-]+\.jpg$/);
  assert.equal(uploaded[0].contentType, 'image/jpeg');
  assert.equal(uploaded[0].bytes.length, 1000);
  assert.equal(uploaded[1].contentType, 'image/png');
  assert.equal(r.orders[0].items[0].image_path, `ws/orders/${uploaded[0].name}`);
  assert.ok(r.orders[0].items.every((i) => !('image' in i)));
  assert.ok(!('image_path' in r.orders[0].items[1]));
  assert.ok(!('image_path' in r.orders[0].items[2]));
  assert.equal(r.warnings.length, 4);
  assert.match(r.warnings.join('\n'), /5 ?MB/);
  assert.equal(JSON.stringify(orders).includes('base64,'), true, 'input not mutated');
});

test('prepareImages: an upload failure is a warning, the order keeps going', async () => {
  const orders = [{ legacy_id: 'a', order_code: 'A', items: [{ name: 'x', image: 'data:image/jpeg;base64,AAAA' }] }];
  const r = await prepareImages(orders, { upload: async () => { throw new Error('boom'); } });
  assert.equal(r.orders[0].items.length, 1);
  assert.ok(!('image' in r.orders[0].items[0]) && !('image_path' in r.orders[0].items[0]));
  assert.equal(r.warnings.length, 1);
});

test('importSummary: imported / skipped / partial failure copy', () => {
  assert.equal(importSummary({ inserted: 3, skipped: 2 }), 'Đã chuyển 3 đơn, bỏ qua 2 đơn đã có');
  assert.match(importSummary({ inserted: 0, skipped: 4 }), /Không có đơn mới/);
  assert.match(importSummary({ inserted: 200, skipped: 0 }, { failed: true, total: 450 }), /200\/450/);
});

test('parseLegacyStorage: reads the two raw localStorage strings; absent or broken is a Vietnamese message', () => {
  const ok = parseLegacyStorage(JSON.stringify([normal()]), JSON.stringify({ shopName: 'S' }));
  assert.equal(ok.orders.length, 1); assert.equal(ok.settings.shopName, 'S'); assert.equal(ok.error, undefined);
  for (const raw of [null, undefined, '', '[]', '{oops', '{"a":1}']) {
    const r = parseLegacyStorage(raw, null);
    assert.ok(r.error, `expected error for ${raw}`);
    assert.deepEqual(r.orders, []);
  }
  assert.equal(parseLegacyStorage(JSON.stringify([normal()]), '{broken').orders.length, 1);
});

test('server warning / skip codes have Vietnamese text and never throw on unknown codes', () => {
  for (const code of ['NO_DEPOSIT_AMOUNT', 'DEPOSIT_OUT_OF_RANGE', 'DEPOSIT_IGNORED_PENDING', 'VN_SHIP_DEFAULTED', 'COMPLETED_DOWNGRADED']) {
    assert.match(serverWarningText({ code, order_code: 'A' }), /^Đơn A: /);
  }
  assert.match(serverWarningText({ code: 'NEW_CODE', order_code: 'B', message: '<b>x</b>' }), /^Đơn B: /);
  assert.match(serverWarningText(null), /./);
  assert.match(skippedReasonText({ reason: 'ALREADY_IMPORTED', order_code: 'A' }), /đã có/);
  assert.match(skippedReasonText({ reason: 'DUPLICATE_ORDER_CODE', order_code: 'A' }), /trùng mã/);
  assert.match(skippedReasonText({ reason: 'INVALID: weird', order_code: 'A' }), /^Đơn A: /);
  assert.match(skippedReasonText({}), /./);
});
