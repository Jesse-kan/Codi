import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { tokenFromHash, render, createApp, parseVietQr, formatVnd, NOT_FOUND_MESSAGE } from '../don/khach.mjs';
import { vietQrPayload, transferNote, depositFor } from '../shared/money.mjs';

const TOKEN = 'A'.repeat(43);
const MSG = 'Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.';

function dom() {
  const { window, document } = parseHTML('<!doctype html><html><body><main id="app"></main></body></html>');
  return { window, document, root: document.getElementById('app') };
}

function qrFor(amount, kind) {
  const note = transferNote('CD-001', 'Hương Trà', kind === 'settlement' ? 'TT' : 'COC');
  return { payload: vietQrPayload({ bankId: 'VCB', accountNumber: '0123456789', amount, note }), note };
}

function baseView(over = {}) {
  return {
    shopName: 'Codi Shop', orderCode: 'CD-001', customerName: 'Hương Trà',
    items: [
      { name: 'Áo khoác', variant: 'Đen / M', qty: 2, subtotalVnd: 800000, imageUrl: 'https://img.example/a.jpg' },
      { name: 'Túi', variant: '', qty: 1, subtotalVnd: 430001, imageUrl: null },
    ],
    total: 1230001, step: 0, tracking: [], depositPct: 50, paid: { deposit: 0, settlement: 0 },
    vnShip: null, due: 615001, dueKind: 'deposit', qr: qrFor(615001, 'deposit'),
    policy: 'Cọc tối thiểu 50%, không hoàn cọc khi hủy.', status: 'pending', reportOpen: false, ...over,
  };
}

const noop = () => Promise.resolve('data:image/png;base64,AAAA');
const text = (root) => root.textContent.replace(/\s+/g, ' ').trim();
const btn = (root, re) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent + ' ' + (b.getAttribute('aria-label') || '')));

test('tokenFromHash', () => {
  assert.equal(tokenFromHash('#abc'), 'abc');
  assert.equal(tokenFromHash('abc'), 'abc');
  assert.equal(tokenFromHash(''), null);
  assert.equal(tokenFromHash('#'), null);
  assert.equal(tokenFromHash(undefined), null);
  assert.equal(tokenFromHash(null), null);
});

test('formatVnd', () => {
  assert.equal(formatVnd(645000), '645.000đ');
  assert.equal(formatVnd(0), '0đ');
});

test('waiting deposit: chooser with ceil amounts, selected pct, QR, note, report button', async () => {
  const { root } = dom();
  const v = baseView();
  const seen = [];
  render(v, root, { qrToDataUrl: (p) => { seen.push(p); return noop(); } });
  const t = text(root);
  assert.match(t, /Codi Shop/);
  assert.match(t, /CD-001/);
  assert.match(t, /Hương Trà/);
  assert.match(t, /Bạn muốn cọc bao nhiêu\?/);
  const pctBtns = [...root.querySelectorAll('[data-pct]')];
  assert.deepEqual(pctBtns.map((b) => b.getAttribute('data-pct')), ['10', '30', '50', '70', '100']);
  assert.equal(pctBtns[2].getAttribute('aria-pressed'), 'true');
  assert.equal(pctBtns[0].getAttribute('aria-pressed'), 'false');
  assert.match(pctBtns[0].textContent, /123\.001đ/); // ceil(1230001 x 10%), the lowest choice
  assert.match(pctBtns[2].textContent, /615\.001đ/); // ceil(1230001/2) at 50%
  assert.match(pctBtns[3].textContent, new RegExp(formatVnd(depositFor(1230001, 70)).replace('.', '\\.')));
  assert.match(pctBtns[4].textContent, /Trả hết/);
  assert.match(pctBtns[4].textContent, /1\.230\.001đ/);
  assert.match(t, /Tối thiểu 10% tổng đơn/);
  assert.match(t, /615\.001đ/);
  assert.match(t, new RegExp(v.qr.note));
  assert.match(t, /Cọc tối thiểu 50%/);
  const img = root.querySelector('img.qr');
  assert.ok(img);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(seen, [v.qr.payload]);
  assert.equal(img.getAttribute('src'), 'data:image/png;base64,AAAA');
  assert.ok(img.getAttribute('alt'));
  const report = btn(root, /Tôi đã chuyển khoản/);
  assert.ok(report && !report.disabled);
});

test('bank info is parsed from the payload and offered for copy', () => {
  const v = baseView();
  const p = parseVietQr(v.qr.payload);
  assert.equal(p.bin, '970436');
  assert.equal(p.account, '0123456789');
  assert.equal(p.amount, 615001);
  const { root } = dom();
  render(v, root, { qrToDataUrl: noop });
  assert.match(text(root), /VCB/);
  assert.match(text(root), /0123456789/);
  assert.equal(parseVietQr('garbage'), null);
  assert.equal(parseVietQr(''), null);
});

test('deposit paid, step 2: no chooser, timeline 0-4, nothing due yet', () => {
  const { root } = dom();
  render(baseView({ step: 2, status: 'deposited', paid: { deposit: 615001, settlement: 0 }, due: 0, dueKind: null, qr: null }), root, { qrToDataUrl: noop });
  assert.equal(root.querySelectorAll('[data-pct]').length, 0);
  assert.equal(root.querySelector('img.qr'), null);
  const lis = [...root.querySelectorAll('ol.timeline > li')];
  assert.equal(lis.length, 5);
  assert.deepEqual(lis.map((l) => l.getAttribute('data-state')), ['done', 'done', 'current', 'todo', 'todo']);
  assert.equal(lis[2].getAttribute('aria-current'), 'step');
  assert.match(text(root), /Đã cọc/);
  assert.match(text(root), /615\.001đ/);
});

test('every step 0..4 marks exactly one current', () => {
  for (let s = 0; s <= 4; s++) {
    const { root } = dom();
    render(baseView({ step: s, due: 0, dueKind: null, qr: null, paid: { deposit: 1, settlement: 0 } }), root, { qrToDataUrl: noop });
    const st = [...root.querySelectorAll('ol.timeline > li')].map((l) => l.getAttribute('data-state'));
    assert.equal(st.filter((x) => x === 'current').length, 1);
    assert.equal(st.indexOf('current'), s);
  }
});

test('tracking codes with copy buttons', async () => {
  const { root } = dom();
  const copied = [];
  render(baseView({ step: 3, tracking: [{ leg: 'cn', code: 'SF123', carrier: 'SF' }, { leg: 'vn', code: 'GHN9', carrier: '' }], due: 0, dueKind: null, qr: null, paid: { deposit: 5, settlement: 0 } }),
    root, { qrToDataUrl: noop, clipboard: { writeText: async (s) => { copied.push(s); } } });
  const t = text(root);
  assert.match(t, /SF123/); assert.match(t, /GHN9/);
  const b = btn(root, /SF123/);
  b.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(copied, ['SF123']);
  assert.match(b.textContent, /Đã sao chép/);
});

test('waiting settlement: ship fee row and 645.000đ due with QR', () => {
  const { root } = dom();
  const v = baseView({ total: 1000000, step: 4, status: 'deposited', paid: { deposit: 500000, settlement: 0 }, vnShip: 145000, due: 645000, dueKind: 'settlement', qr: qrFor(645000, 'settlement') });
  render(v, root, { qrToDataUrl: noop });
  const t = text(root);
  assert.match(t, /Phí ship/);
  assert.match(t, /145\.000đ/);
  assert.match(t, /645\.000đ/);
  assert.match(t, /TT CD-001/);
  assert.equal(root.querySelectorAll('[data-pct]').length, 0);
  assert.ok(root.querySelector('img.qr'));
});

test('reportOpen disables the report button with the waiting text', () => {
  const { root } = dom();
  render(baseView({ reportOpen: true }), root, { qrToDataUrl: noop });
  const b = [...root.querySelectorAll('button')].find((x) => /Đã báo shop, chờ shop xác nhận/.test(x.textContent));
  assert.ok(b && b.disabled);
  assert.equal(btn(root, /^Tôi đã chuyển khoản/), undefined);
  for (const p of root.querySelectorAll('[data-pct]')) assert.ok(p.disabled); // server refuses a change while a report is open
});

test('completed and cancelled', () => {
  let { root } = dom();
  render(baseView({ status: 'completed', step: 4, vnShip: 0, paid: { deposit: 615001, settlement: 614999 }, due: 0, dueKind: null, qr: null }), root, { qrToDataUrl: noop });
  assert.match(text(root), /Đơn đã hoàn tất/);
  assert.equal(root.querySelector('img.qr'), null);
  assert.equal(btn(root, /chuyển khoản/), undefined);
  ({ root } = dom());
  render(baseView({ status: 'cancelled', due: 0, dueKind: null, qr: null }), root, { qrToDataUrl: noop });
  assert.match(text(root), /Đơn đã hủy/);
  assert.equal(root.querySelector('ol.timeline'), null);
  assert.equal(root.querySelector('img.qr'), null);
  assert.equal(root.querySelectorAll('[data-pct]').length, 0);
});

test('404 body shows ONLY the server message', () => {
  const { root } = dom();
  render({ message: MSG }, root, {});
  assert.equal(text(root), MSG);
  assert.equal(root.querySelectorAll('button, img, ol, a').length, 0);
  assert.equal(NOT_FOUND_MESSAGE, MSG);
});

test('hostile strings are text only', () => {
  const { root } = dom();
  const evil = '<img src=x onerror="window.__x=1">';
  render(baseView({
    shopName: evil, customerName: evil, orderCode: evil, policy: evil,
    items: [{ name: evil, variant: evil, qty: 1, subtotalVnd: 1, imageUrl: 'javascript:alert(1)' }],
    tracking: [{ leg: 'cn', code: evil, carrier: evil }], step: 3, due: 0, dueKind: null, qr: null, paid: { deposit: 1, settlement: 0 },
  }), root, { qrToDataUrl: noop });
  assert.equal(root.querySelectorAll('img').length, 0); // no injected img, hostile image URL rejected
  assert.ok(text(root).includes(evil));
  assert.equal(root.querySelectorAll('[onerror]').length, 0);
  assert.equal(root.querySelectorAll('script').length, 0);
});

test('only whitelisted fields are ever displayed', () => {
  const { root } = dom();
  render({ ...baseView(), customerPhone: '0909123456', phone: '0909123456', notes: 'GHI CHU NOI BO', profit: 777777, exchangeRate: 3456.5, unitPrice: 424242,
    items: [{ name: 'Áo', variant: '', qty: 1, subtotalVnd: 5, imageUrl: null, unit_price: 424242, profit: 99 }] }, root, { qrToDataUrl: noop });
  const t = text(root);
  for (const s of ['0909123456', 'GHI CHU NOI BO', '777777', '777.777', '3456.5', '424242', '424.242']) assert.ok(!t.includes(s), s);
});

test('copy buttons for bank number, amount and note', async () => {
  const { root } = dom();
  const copied = [];
  const v = baseView();
  render(v, root, { qrToDataUrl: noop, clipboard: { writeText: async (s) => { copied.push(s); } } });
  btn(root, /Sao chép số tài khoản/).click();
  btn(root, /Sao chép số tiền/).click();
  btn(root, /Sao chép nội dung/).click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(copied, ['0123456789', '615001', v.qr.note]);
});

test('copy falls back and reports failure without throwing', async () => {
  const { root } = dom();
  render(baseView(), root, { qrToDataUrl: noop, clipboard: { writeText: async () => { throw new Error('denied'); } } });
  const b = btn(root, /Sao chép nội dung/);
  b.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(b.textContent, /Không sao chép được/);
});

test('QR fallback without bank rows tells the customer to message the shop', async () => {
  const { root } = dom();
  render(baseView({ qr: { payload: 'garbage', note: 'COC CD-001' } }), root, { qrToDataUrl: noop });
  await new Promise((r) => setTimeout(r, 0));
  render(baseView({ qr: { payload: 'garbage', note: 'COC CD-001' } }), root, { qrToDataUrl: () => Promise.reject(new Error('x')) });
  await new Promise((r) => setTimeout(r, 0));
  assert.match(text(root), /Không tạo được mã QR\. Vui lòng nhắn shop/);
  assert.ok(!/theo thông tin bên dưới/.test(text(root)));
});

test('only https image URLs are used', () => {
  const { root } = dom();
  render(baseView({ items: [{ name: 'a', variant: '', qty: 1, subtotalVnd: 1, imageUrl: 'http://img.example/a.jpg' }, { name: 'b', variant: '', qty: 1, subtotalVnd: 1, imageUrl: 'https://img.example/b.jpg' }] }), root, { qrToDataUrl: noop });
  assert.deepEqual([...root.querySelectorAll('img.thumb')].map((i) => i.getAttribute('src')), ['https://img.example/b.jpg']);
});

test('copy gives aria-live feedback', async () => {
  const { root } = dom();
  render(baseView(), root, { qrToDataUrl: noop, clipboard: { writeText: async () => {} } });
  btn(root, /Sao chép nội dung/).click();
  await new Promise((r) => setTimeout(r, 0));
  const live = root.querySelector('[aria-live]');
  assert.ok(live);
  assert.match(live.textContent, /Đã sao chép/);
});

test('missing QR library shows a text fallback instead of a broken image', async () => {
  const { root } = dom();
  render(baseView(), root, { qrToDataUrl: () => Promise.reject(new Error('no lib')) });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(root.querySelector('img.qr'), null);
  assert.match(text(root), /Không tạo được mã QR/);
  assert.match(text(root), /0123456789/);
});

test('due without bank settings tells the customer to message the shop', () => {
  const { root } = dom();
  render(baseView({ qr: null }), root, { qrToDataUrl: noop });
  assert.match(text(root), /Shop chưa cập nhật thông tin chuyển khoản/);
});

// ---------------------------------------------------------------- controller
function fakeWin(hash, document) {
  const calls = { replace: [] };
  const listeners = {};
  const win = {
    document,
    location: { hash, pathname: '/Codi/don/', search: '' },
    history: { replaceState: (s, t, url) => { calls.replace.push(url); win.location.hash = ''; } },
    addEventListener: (n, f) => { (listeners[n] ??= []).push(f); },
    navigator: {},
  };
  return { win, calls, listeners };
}
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = await handler(calls[calls.length - 1]);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('app: token stays in the hash (never sent to server in the URL), view call is no-store, token never logged', async () => {
  const { document, root } = dom();
  const { win, calls } = fakeWin('#' + TOKEN, document);
  const logged = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.join(' '));
  try {
    const f = fakeFetch(() => ({ status: 200, body: baseView() }));
    const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x.supabase.co', qrToDataUrl: noop });
    const p = app.load();
    await p;
    assert.deepEqual(calls.replace, []); // the fragment stays: reload and re-open keep working
    assert.equal(win.location.hash, '#' + TOKEN);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, 'https://x.supabase.co/functions/v1/order-link');
    assert.equal(f.calls[0].init.method, 'POST');
    assert.equal(f.calls[0].init.cache, 'no-store');
    assert.equal(f.calls[0].init.referrerPolicy, 'no-referrer');
    assert.deepEqual(f.calls[0].body, { action: 'view', token: TOKEN });
    assert.match(text(root), /Codi Shop/);
  } finally { Object.assign(console, orig); }
  assert.ok(!logged.some((l) => l.includes(TOKEN)));
});

test('app: no token in hash shows the invalid-link message only, no request', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('', document);
  const f = fakeFetch(() => ({ status: 200, body: {} }));
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  assert.equal(f.calls.length, 0);
  assert.equal(text(root), MSG);
});

test('app: server 404 shows only the server message', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 404, body: { message: MSG } }));
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  assert.equal(text(root), MSG);
});

test('app: network failure shows an offline state with retry that recovers', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  let fail = true;
  const f = fakeFetch(() => { if (fail) throw new TypeError('network'); return { status: 200, body: baseView() }; });
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  assert.match(text(root), /Không kết nối được/);
  assert.ok(!text(root).includes(TOKEN));
  fail = false;
  btn(root, /Thử lại/).click();
  await tick();
  assert.match(text(root), /Codi Shop/); // token was kept in memory for the retry
  assert.equal(f.calls.length, 2);
});

test('app: choose 70% posts pct and re-renders with the new amount', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(({ body }) => body.action === 'choose_deposit'
    ? { status: 200, body: baseView({ depositPct: 70, due: 861001, qr: qrFor(861001, 'deposit') }) }
    : { status: 200, body: baseView() });
  const seen = [];
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: (p) => { seen.push(p); return noop(); } });
  await app.load();
  root.querySelector('[data-pct="70"]').click();
  await tick();
  assert.deepEqual(f.calls[1].body, { action: 'choose_deposit', token: TOKEN, pct: 70 });
  assert.equal(root.querySelector('[data-pct="70"]').getAttribute('aria-pressed'), 'true');
  assert.match(text(root), /861\.001đ/);
  assert.equal(parseVietQr(seen[seen.length - 1]).amount, 861001);
});

test('app: choose rejects pct outside 10..100 client-side', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 200, body: baseView() }));
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  await app.load();
  for (const bad of [9, 0, 101, 50.5, NaN, '70']) await assert.rejects(() => app.chooseDeposit(bad), RangeError);
  assert.equal(f.calls.length, 1);
});

test('app: report_transfer cannot be double submitted', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fakeFetch(async ({ body }) => {
    if (body.action === 'report_transfer') { await gate; return { status: 200, body: baseView({ reportOpen: true }) }; }
    return { status: 200, body: baseView() };
  });
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  await app.load();
  const b = btn(root, /^Tôi đã chuyển khoản/);
  b.click(); b.click();
  await app.reportTransfer();
  release();
  await tick();
  assert.equal(f.calls.filter((c) => c.body.action === 'report_transfer').length, 1);
  assert.ok([...root.querySelectorAll('button')].some((x) => x.disabled && /Đã báo shop, chờ shop xác nhận/.test(x.textContent)));
  await app.reportTransfer();
  assert.equal(f.calls.filter((c) => c.body.action === 'report_transfer').length, 1);
});

test('app: a 409 on choose keeps the page and shows the server message inline', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(({ body }) => body.action === 'choose_deposit'
    ? { status: 409, body: { message: 'Shop đã nhận cọc, không đổi được mức cọc' } }
    : { status: 200, body: baseView() });
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  await app.load();
  root.querySelector('[data-pct="70"]').click();
  await tick();
  assert.match(text(root), /Shop đã nhận cọc/);
  assert.match(text(root), /Codi Shop/);
  assert.ok(root.querySelector('[role="alert"]'));
});

test('app: hashchange with a new token reloads', async () => {
  const { document, root } = dom();
  const { win, calls, listeners } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 200, body: baseView() }));
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  app.start();
  await tick();
  win.location.hash = '#' + 'B'.repeat(43);
  listeners.hashchange[0]();
  await tick();
  assert.equal(f.calls[f.calls.length - 1].body.token, 'B'.repeat(43));
  assert.equal(calls.replace.length, 0);
});

test('app: no QRCode global on the page -> text fallback, not a broken image', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 200, body: baseView() }));
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x' }).load(); // default qr, win.QRCode undefined
  await tick();
  assert.equal(root.querySelector('img.qr'), null);
  assert.match(text(root), /Không tạo được mã QR/);
  assert.match(text(root), /0123456789/);
});

test('app: reload with the same hash re-fetches the order with the same token', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 200, body: baseView() }));
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  const { root: root2 } = dom();
  await createApp({ win, root: root2, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].body, { action: 'view', token: TOKEN });
  assert.match(text(root2), /Codi Shop/);
  assert.ok(!text(root2).includes(MSG));
});

test('app: 500 on view shows a generic message and retry', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 500, body: { message: 'internal detail' } }));
  await createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop }).load();
  assert.match(text(root), /Có lỗi xảy ra, vui lòng thử lại/);
  assert.ok(!text(root).includes('internal detail'));
  assert.ok(btn(root, /Thử lại/));
});

test('app: 500 on an action keeps the page and shows an inline message', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(({ body }) => body.action === 'report_transfer' ? { status: 500, body: { message: 'Có lỗi xảy ra, vui lòng thử lại.' } } : { status: 200, body: baseView() });
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  await app.load();
  await app.reportTransfer();
  assert.match(text(root), /Codi Shop/);
  assert.ok(root.querySelector('[role="alert"]'));
  const b = btn(root, /^Tôi đã chuyển khoản/);
  assert.ok(b && !b.disabled); // can try again
});

test('app: 409 keeps the inline error and refreshes the view (chooser gone once deposit is paid)', async () => {
  const { document, root } = dom();
  const { win } = fakeWin('#' + TOKEN, document);
  let views = 0;
  const f = fakeFetch(({ body }) => {
    if (body.action === 'choose_deposit') return { status: 409, body: { message: 'Shop đã nhận cọc, không đổi được mức cọc' } };
    views++;
    return { status: 200, body: views === 1 ? baseView() : baseView({ status: 'deposited', paid: { deposit: 615001, settlement: 0 }, due: 0, dueKind: null, qr: null }) };
  });
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  await app.load();
  root.querySelector('[data-pct="70"]').click();
  await tick();
  assert.match(text(root), /Shop đã nhận cọc/);
  assert.ok(root.querySelector('[role="alert"]'));
  assert.equal(root.querySelectorAll('[data-pct]').length, 0);
  assert.equal(f.calls.map((c) => c.body.action).join(','), 'view,choose_deposit,view');
});

test('app: stale response for token A never overwrites token B, actions use B', async () => {
  const { document, root } = dom();
  const { win, listeners } = fakeWin('#' + 'A'.repeat(43), document);
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fakeFetch(async ({ body }) => {
    if (body.token === 'A'.repeat(43)) { await gate; return { status: 200, body: baseView({ shopName: 'Shop A' }) }; }
    return { status: 200, body: baseView({ shopName: 'Shop B' }) };
  });
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  const first = app.start();
  win.location.hash = '#' + 'B'.repeat(43);
  listeners.hashchange[0]();
  await tick();
  assert.match(text(root), /Shop B/);
  release();
  await first;
  await tick();
  assert.match(text(root), /Shop B/);
  assert.ok(!/Shop A/.test(text(root)));
  root.querySelector('[data-pct="70"]').click();
  await tick();
  const acts = f.calls.filter((c) => c.body.action === 'choose_deposit');
  assert.equal(acts.length, 1);
  assert.equal(acts[0].body.token, 'B'.repeat(43));
});

test('app: hashchange to the same token does not reload', async () => {
  const { document, root } = dom();
  const { win, listeners } = fakeWin('#' + TOKEN, document);
  const f = fakeFetch(() => ({ status: 200, body: baseView() }));
  const app = createApp({ win, root, fetchImpl: f, baseUrl: 'https://x', qrToDataUrl: noop });
  app.start();
  await tick();
  listeners.hashchange[0]();
  await tick();
  assert.equal(f.calls.length, 1);
});
