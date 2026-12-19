// E2E smoke for the owner app shell (Task 8b-1). No new deps: node http static server + preinstalled Playwright.
// orders-api.mjs is replaced by a stub; external hosts (CDNs, fonts, esm.sh) are aborted so the run is deterministic
// and proves the layout does not depend on Tailwind.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.E2E_SHOTS || path.join(process.env.TMPDIR || '/tmp', 'codi-e2e-owner');
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = path.normalize(decodeURIComponent(url.pathname));
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// Stub of orders-api.mjs: same export surface; state comes from window.__STUB, calls are logged in window.__calls.
const STUB = `
const S = () => window.__STUB;
const log = (name, arg) => { (window.__calls ??= []).push([name, arg]); };
export class OrdersApiError extends Error { constructor(code, message, detail) { super(message || code); this.code = code; this.detail = detail ?? null; } }
export class ConflictError extends OrdersApiError { constructor(d) { super('VERSION_CONFLICT', 'conflict', d); this.by = d?.by ?? null; } }
export class FloorError extends OrdersApiError { constructor(d) { super('DEPOSIT_BELOW_FLOOR', 'floor', d); this.shortBy = d?.shortBy ?? null; } }
export class SettlementError extends OrdersApiError { constructor(d) { super('SETTLEMENT_BELOW_DUE', 'due', d); this.shortBy = d?.shortBy ?? null; } }
export const session = async () => (S().loggedIn === false ? null : { access_token: 't' });
export const signIn = async (email) => { log('signIn', email); };
export const signOut = async () => { log('signOut'); };
export const onSignedOut = async (cb) => { window.__fireSignedOut = cb; return () => {}; };
export const listWorkspaces = async () => S().workspaces;
export const setActiveWorkspace = (id) => { log('setActiveWorkspace', id); S().active = id; };
export const activeWorkspace = async () => { const l = S().workspaces; if (l.length === 1) return l[0]; return l.find((w) => w.id === S().active) ?? null; };
export const listOrders = async (f = {}) => { log('listOrders', f);
  const q = (f.q || '').toLowerCase();
  return S().orders.filter((o) => (!f.status || o.status === f.status) && (!q || (o.order_code + ' ' + o.customer_name + ' ' + (o.customer_phone||'')).toLowerCase().includes(q))); };
export const latestActivity = async (ids) => Object.fromEntries(ids.filter((i) => S().activity[i]).map((i) => [i, S().activity[i]]));
export const financeReport = async () => ({
  sales:[{id:'o3',name:'CD-003',total:890000,cost:650000,date:'2026-01-01'}],
  payments:[{id:'o2',name:'CD-002',kind:'deposit',date:'2026-01-01',amount:1250000}],
  journal:S().journal||[]
});
export const saveFinanceEntry = async (ws,row,remove)=>{
  log('finance',ws);
  if(S().conflict)throw Object.assign(new Error('changed'),{code:'ENTRY_CONFLICT'});
  S().journal=remove?[]:[{...row,version:row.version+1}];
};
export const todayCounts = async () => S().counts;
export const listOrdersToCheck = async () => S().toCheck ?? { today: '2026-12-16', items: [], noDeadline: 0 };
export const listOpenReports = async () => S().reports.filter((r) => !S().dismissed?.includes(r.id));
export const getSettings = async () => S().settings;
export const getFxData = async () => structuredClone(S().fx);
export const subscribe = async () => () => {};
export const dismissReport = async (a) => { log('dismissReport', a); (S().dismissed ??= []).push(a.reportId); };
export const confirmDeposit = async (a) => { log('confirmDeposit', a); if (S().floor) throw new FloorError({ shortBy: S().floor }); };
export const confirmSettlement = async (a) => { log('confirmSettlement', a); };
export const saveSettings = async (a) => { log('saveSettings', a); Object.assign(S().settings, a.settings); };
export const setFxOverride = async (a) => { log('setFxOverride', a);
  if (S().noFxReceipt === a.code) return null;
  if (S().failFx === a.code) throw new Error('Lỗi kết nối');
  if (a.vndPerUnit === null) delete S().fx.overrides[a.code];
  else S().fx.overrides[a.code] = a.vndPerUnit;
  return { code: a.code, vnd_per_unit: a.vndPerUnit }; };
export const telegramTest = async (id) => { log('telegramTest', id); };
export const getOrder = async (id) => { log('getOrder', id); const d = S().details?.[id]; return d ? JSON.parse(JSON.stringify(d)) : null; };
export const saveOrder = async (a) => { log('saveOrder', a);
  if (S().conflict) throw new ConflictError({ by: 'Linh' });
  if (S().dup > 0) { S().dup--; throw new OrdersApiError('DUPLICATE_ORDER_CODE', 'Mã đơn đã tồn tại.'); }
  const id = a.order.id ?? 'onew';
  S().details ??= {};
  S().details[id] = { id, status: 'pending', version: (a.expectedVersion ?? 0) + 1, tracking_step: 0, vn_ship: null, rate_locked: false, payments: [], open_reports: [],
    activity: [{ actor_label: 'Mai', action: a.expectedVersion == null ? 'created' : 'edited', at: new Date().toISOString() }], customer_token: 'NEWTOK', ...S().details[id], ...a.order, items: a.order.items ?? S().details[id]?.items ?? [], version: (a.expectedVersion ?? 0) + 1 };
  return S().details[id]; };
export const setStep = async (a) => { log('setStep', a); if (S().actionConflict) throw new ConflictError({ by: 'Linh' }); if (S().shipLocked) throw new OrdersApiError('ORDER_LOCKED', 'locked'); };
export const completeOrder = async (a) => { log('completeOrder', a); };
export const cancelOrder = async (a) => { log('cancelOrder', a); };
export const rotateCustomerLink = async (a) => { log('rotateCustomerLink', a); };
export const uploadOrderImage = async (a) => { if (S().uploadFail) throw new OrdersApiError('UPLOAD_FAILED', 'net'); log('uploadOrderImage', { workspaceId: a.workspaceId, name: a.name, contentType: a.contentType, size: a.bytes.length }); return a.workspaceId + '/orders/' + a.name; };
export const importLegacyOrders = async (a) => { log('importLegacyOrders', a);
  if (S().importFail) { const e = new OrdersApiError('INVALID_PAYLOAD', 'Dữ liệu gửi lên không hợp lệ. (đã nhập 200/450 đơn trước khi lỗi)'); e.partial = S().importFail; throw e; }
  return S().importSeq?.length ? S().importSeq.shift() : S().importResult; };
export const customerLinkUrl = (token) => 'https://shop.example/Codi/don/#' + token;
export const shareMessage = ({ customerName, orderCode, url }) => 'Chào ' + customerName + ', shop gửi link theo dõi đơn ' + orderCode + ': ' + url;
`;

const NOW = Date.now();
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const XSS = '<img src=x onerror="window.__xss=1">Lan';
const data = () => ({
  loggedIn: true,
  workspaces: [{ id: 'w1', shopName: 'Shop Mai <b>Xinh</b>' }],
  counts: { reportsOpen: 1, toOrder: 2, postsPending: 3 },
  orders: [
    { id: 'o1', order_code: 'CD-001', customer_name: XSS, customer_phone: '0901234567', sale_price: 1230001, status: 'pending', tracking_step: 0, version: 1 },
    { id: 'o2', order_code: 'CD-002', customer_name: 'Hương Trà', customer_phone: '0912345678', sale_price: 2500000, status: 'deposited', tracking_step: 2, version: 4 },
    { id: 'o3', order_code: 'CD-003', customer_name: 'Bảo Ngọc', customer_phone: '0933333333', sale_price: 890000, status: 'completed', tracking_step: 4, version: 7 },
  ],
  activity: {
    o1: { actor_label: 'Mai', action: 'created', at: iso(30) },
    o2: { actor_label: 'Linh', action: 'deposit_confirmed', at: iso(60 * 30) },
  },
  reports: [{ id: 'r1', kind: 'deposit', amount: 1250000, status: 'open', order: { id: 'o2', order_code: 'CD-002', customer_name: 'Hương Trà', version: 4 } }],
  details: {
    o1: { ordered_at: '2025-12-14', id: 'o1', order_code: 'CD-001', customer_name: XSS, customer_phone: '0901234567', eta: '7-10 ngày', notes: 'giao giờ HC', policy: 'Cọc 50%', currency: 'CNY', exchange_rate: 3650, rate_locked: false,
      sale_price: 776500, profit: 10000, deposit_pct: 50, vn_ship: null, status: 'pending', tracking_step: 0, version: 1, customer_token: 'TOKEN-ABC',
      items: [{ name: 'Áo khoác', variant: 'đen M', qty: 2, unit_price: 100, ship_fee: 10, fee_type: 'vnd', fee_val: 5000 }],
      tracking: [{ leg: 'cn', code: 'SF123', carrier: 'SF' }], payments: [],
      open_reports: [{ id: 'r9', kind: 'deposit', amount: 400000, status: 'open' }],
      activity: [{ actor_label: 'Mai', action: 'created', at: iso(30) }, { actor_label: 'Linh', action: 'step_changed', detail: { from: 1, to: 2 }, at: iso(10) }] },
    o2: { ordered_at: '2025-12-14', id: 'o2', order_code: 'CD-002', customer_name: 'Hương Trà', currency: 'CNY', exchange_rate: 3650, rate_locked: true, sale_price: 2500000, profit: 0, deposit_pct: 50, vn_ship: null,
      status: 'deposited', tracking_step: 2, version: 4, customer_token: 'TOKEN-TWO',
      items: [{ name: 'Giày', qty: 1, unit_price: 600, ship_fee: 0, fee_type: 'pct', fee_val: 10 }], tracking: [],
      payments: [{ kind: 'deposit', amount: 1250000, confirmed_at: iso(60 * 30) }], open_reports: [], activity: [{ actor_label: 'Linh', action: 'deposit_confirmed', at: iso(60 * 30) }] },
    o4: { id: 'o4', order_code: 'CD-004X', customer_name: 'Minh', currency: 'VND', exchange_rate: 1, rate_locked: true, sale_price: 2500000, profit: 0, deposit_pct: 50, vn_ship: 30000,
      status: 'deposited', tracking_step: 4, version: 6, customer_token: 'TOKEN-FOUR',
      items: [{ name: 'Túi', qty: 1, unit_price: 2500000, ship_fee: 0, fee_type: 'vnd', fee_val: 0 }], tracking: [],
      payments: [{ kind: 'deposit', amount: 1250000, confirmed_at: iso(60 * 30) }], open_reports: [], activity: [] },
    o3: { id: 'o3', order_code: 'CD-003', customer_name: 'Bảo Ngọc', currency: 'VND', exchange_rate: 1, rate_locked: true, sale_price: 890000, profit: 0, deposit_pct: 50, vn_ship: 0,
      status: 'completed', tracking_step: 4, version: 7, customer_token: 'TOKEN-THREE',
      items: [{ name: 'Váy', qty: 1, unit_price: 890000, ship_fee: 0, fee_type: 'vnd', fee_val: 0 }], tracking: [], payments: [{ kind: 'deposit', amount: 445000 }, { kind: 'settlement', amount: 445000 }], open_reports: [], activity: [] },
  },
  settings: { shop_name: 'Shop Mai', shop_phone: '0909000111', bank_id: 'VCB', bank_number: '0123456789', bank_owner: 'NGUYEN THI MAI', deposit_policy: 'Cọc tối thiểu 50%, không hoàn cọc khi hủy.', default_deposit_pct: 50, telegram_chat_id: '' },
  fx: { rates: { CNY: 3600, USD: 25400, JPY: 170 }, overrides: { CNY: 3650, JPY: 165.5 } },
});

let failures = 0;
const results = [];
function check(name, ok, extra = '') { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failures++; }

const browser = await chromium.launch(process.env.CHROME_CHANNEL ? {channel:process.env.CHROME_CHANNEL} : {});
async function open(stub, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.addInitScript((s) => { window.__STUB = s; }, stub);
  await page.route('**/don-hang-staging/orders-api.mjs', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }));
  await page.route((u) => !['127.0.0.1', 'localhost'].includes(u.hostname), (r) => r.abort());
  page.on('dialog', (d) => { check('no alert()/confirm()/prompt()', false, d.message()); d.dismiss(); });
  await page.goto(`${base}/don-hang-staging/${hash}`);
  return { ctx, page, pageErrors };
}
const noHScroll = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
const calls = (page) => page.evaluate(() => window.__calls ?? []);

try {
  {
    const sample = data();
    sample.workspaces[0].shopName = 'Shop mẫu';
    sample.fx.rates.KRW = 18.4;
    const { ctx, page, pageErrors } = await open(sample, '#/cai-dat');
    await page.click('#cfg-rate summary');
    await page.waitForSelector('#fx-CNY');
    await page.screenshot({ path: path.join(SHOTS, 'ty-gia.png') });
    await page.fill('#fx-CNY', '3950');
    await page.click('.tab[data-tab="don-hang"]');
    await page.waitForSelector('#dlg-ask[open]', { timeout: 3000 });
    await page.click('#ask-cancel');
    check('fx unsaved edits survive cancelled navigation', await page.inputValue('#fx-CNY') === '3950');
    await page.evaluate(() => { window.__STUB.noFxReceipt = 'CNY'; });
    await page.click('#fx-save');
    check('fx an empty RPC receipt never counts as success', /CNY/.test(await page.innerText('#fx-error')) &&
      await page.isEnabled('#fx-save'));
    await page.evaluate(() => { window.__STUB.noFxReceipt = null; });
    await page.fill('#fx-q', 'EUR');
    await page.selectOption('#mode-EUR', 'fixed');
    await page.fill('#fx-EUR', '28000');
    await page.fill('#fx-q', '');
    await page.click('#fx-save');
    await page.waitForSelector('#fx-status:not(:empty)');
    check('fx non-pinned override remains visible', await page.inputValue('#fx-EUR') === '28000');
    await page.evaluate(() => { location.hash = '#/don/moi'; });
    await page.waitForSelector('#ed-rate');
    check('fx new order uses newly saved default', await page.inputValue('#ed-rate') === '3950');
    await page.fill('#ed-rate', '4100');
    await page.fill('[data-it="0"][data-f="unitPrice"]', '100');
    await page.fill('[data-it="0"][data-f="name"]', 'Áo');
    await page.click('#ed-save');
    await page.waitForSelector('#ed-more');
    check('fx custom rate saved on just one order', (await calls(page)).find(([name]) => name === 'saveOrder')[1].order.exchange_rate === 4100);
    await page.evaluate(() => { location.hash = '#/don/moi'; });
    await page.waitForFunction(() => document.querySelector('#ed-rate')?.value === '3950');
    check('fx per-order edit leaves shop rate alone', await page.evaluate(() => window.__STUB.fx.overrides.CNY === 3950));
    await page.evaluate(() => { location.hash = '#/don/o1'; });
    await page.waitForFunction(() => document.querySelector('[data-f="orderCode"]')?.value === 'CD-001');
    check('fx existing order keeps historic rate', await page.inputValue('#ed-rate') === '3650');
    check('no fx page errors', !pageErrors.length, pageErrors.join(', '));
    await ctx.close();
  }
  // ---- main flow: one shop
  {
    const { ctx, page, pageErrors } = await open(data());
    await page.waitForSelector('text=Xác nhận tiền vào');
    check('shop name in header (escaped, shown as text)', (await page.textContent('#shop-name')) === 'Shop Mai <b>Xinh</b>');
    const tiles = await page.$$eval('.tile b', (n) => n.map((x) => x.textContent));
    check('three count tiles', JSON.stringify(tiles) === '["1","2","3"]', tiles.join(','));
    const card = page.locator('article.report');
    check('report card renders with two buttons', (await card.count()) === 1 && (await card.locator('button').count()) === 2);
    check('report card shows name, code, amount, kind', /Hương Trà/.test(await card.innerText()) && /CD-002/.test(await card.innerText()) && /1\.250\.000đ/.test(await card.innerText()) && /Cọc/.test(await card.innerText()));
    check('XSS name renders as text', (await page.locator('.order-card .name').first().textContent()).includes('<img src=x onerror') && (await page.locator('.order-card img').count()) === 0 && !(await page.evaluate(() => window.__xss)));
    let w = await noHScroll(page); check('no horizontal scroll: Hôm nay', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    const tabs = await page.$$eval('.tab', (n) => n.map((x) => x.textContent.trim() + '>' + x.getAttribute('href')));
    check('shared five tabs', tabs.length === 5 && tabs[2] === 'Kho đồ>../studio-staging/#/kho-do' && tabs[3] === 'Bài viết>../studio-staging/#/bai-viet', tabs.join(' | '));
    const small = await page.$$eval('.tab, .btn, .chip', (n) => n.filter((x) => x.getBoundingClientRect().height && x.getBoundingClientRect().height < 44).length);
    check('touch targets >= 44px (tabs, buttons)', small === 0, `${small} too small`);
    await page.screenshot({ path: path.join(SHOTS, 'hom-nay.png') });

    // Đã nhận tiền dialog: floor error then copy text
    await card.getByRole('button', { name: 'Đã nhận tiền' }).click();
    await page.waitForSelector('dialog#dlg-confirm[open]');
    check('dialog prefilled with report amount', (await page.inputValue('#confirm-amount')) === '1250000');
    await page.evaluate(() => { window.__STUB.floor = 15000; });
    await page.click('#confirm-submit');
    await page.waitForFunction(() => /thiếu/.test(document.getElementById('confirm-error').textContent));
    check('FloorError text', (await page.textContent('#confirm-error')) === 'Khách chuyển thiếu 15.000đ để đủ cọc tối thiểu 10%', await page.textContent('#confirm-error'));
    check('copy-message button visible', await page.isVisible('#confirm-copy'));
    await page.screenshot({ path: path.join(SHOTS, 'xac-nhan-thieu.png') });
    await page.keyboard.press('Escape');
    check('dialog closes with Escape', !(await page.locator('dialog#dlg-confirm[open]').count()));
    await page.evaluate(() => { window.__STUB.floor = 0; });
    await card.getByRole('button', { name: 'Đã nhận tiền' }).click();
    await page.click('#confirm-submit');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'confirmDeposit' && c[1].expectedVersion === 4 && c[1].amount === 1250000));
    check('confirmDeposit called with order version', true);

    // dismiss
    await page.waitForSelector('article.report');
    await page.getByRole('button', { name: 'Chưa thấy' }).click();
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'dismissReport'));
    const dis = (await calls(page)).find((c) => c[0] === 'dismissReport');
    check('"Chưa thấy" calls dismissReport on the stub', dis && dis[1].reportId === 'r1', JSON.stringify(dis));

    // Đơn hàng
    await page.click('.tab[data-tab="don-hang"]');
    await page.waitForSelector('#orders-list .order-card');
    check('orders list shows 3 cards', (await page.locator('#orders-list .order-card').count()) === 3);
    check('card shows activity line', /Mai tạo đơn \d\d:\d\d/.test(await page.locator('#orders-list .order-card').first().innerText()) || /Mai tạo đơn \d\d\/\d\d/.test(await page.locator('#orders-list .order-card').first().innerText()));
    w = await noHScroll(page); check('no horizontal scroll: Đơn hàng', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    await page.screenshot({ path: path.join(SHOTS, 'don-hang.png') });
    await page.getByRole('button', { name: 'Đã cọc' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#orders-list .order-card').length === 1);
    check('status chip filters (calls listOrders with status)', (await calls(page)).some((c) => c[0] === 'listOrders' && c[1].status === 'deposited'));
    await page.getByRole('button', { name: 'Tất cả' }).click();
    await page.fill('#order-q', '0912');
    await page.waitForFunction(() => document.querySelectorAll('#orders-list .order-card').length === 1);
    check('search by phone (debounced)', (await page.locator('#orders-list .code').textContent()) === 'CD-002');
    await page.locator('#orders-list .order-card').click();
    await page.waitForSelector('#ed-form');
    check('card tap opens the editor at #/don/<id>', page.url().endsWith('#/don/o2') && (await page.textContent('#ed-code')) === 'CD-002');
    await page.goto(`${base}/don-hang-staging/#/hom-nay`);
    await page.waitForSelector('#fab');
    await page.click('#fab');
    await page.waitForSelector('#ed-form');
    check('"+ Lên đơn mới" opens the new-order editor', page.url().endsWith('#/don/moi') && (await page.inputValue('[data-f="orderCode"]')) === 'CD-004');

    await page.click('a[href="#/hom-nay"]');
    await page.click('.codi-fin-link');
    await page.waitForSelector('.metric .amt');
    await page.evaluate(() => document.querySelector('#toasts').replaceChildren());
    for (const width of [320,390,768,1280]) {
      await page.setViewportSize({width,height:844});
      const {sw,iw}=await noHScroll(page);
      check('no finance overflow at '+width,sw<=iw);
    }
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({ path: path.join(SHOTS, 'tai-chinh.png'), animations: 'disabled' });
    check('finance only counts completed sales', /240.000/.test(await page.innerText('.metric .amt')));
    await page.click('[data-a="record"]');
    await page.fill('#in-value','100000');
    await page.fill('#in-note','<img src=x onerror="window.__xss=1">');
    await page.click('#foot button');
    await page.waitForSelector('[data-a="entry:0"]');
    check('expense lowers profit', /140.000/.test(await page.innerText('.metric .amt')));
    await page.click('[data-a="fin:1"]');
    await page.selectOption('#ledgerType','1');
    check('filter income', await page.locator('[data-a="entry:0"]').count()===0);
    await page.selectOption('#ledgerType','2');
    check('filter expenses', await page.locator('[data-a="entry:0"]').count()===1);
    check('manual notes inert',await page.locator('[data-a="entry:0"] img').count()===0);
    await page.click('[data-a="entry:0"]');
    await page.selectOption('#cat','3');
    await page.evaluate(()=>window.__STUB.conflict=true);
    await page.click('#foot button');
    await page.waitForSelector('#err:not([hidden])');
    check('stale write leaves draft',await page.inputValue('#in-value')==='100000');
    await page.evaluate(()=>window.__STUB.conflict=false);
    await page.click('#foot button');
    await page.click('[data-a="fin:0"]');
    check('purchase is cash only',/240.000/.test(await page.innerText('.metric .amt')));
    await page.click('[data-a="entry:0"]');
    await page.click('[data-a="remove:0"]');
    await page.click('#foot button');
    await page.waitForSelector('[data-a="entry:0"]',{state:'detached'});
    check('finance changes pinned to shop', (await calls(page)).filter(x=>x[0]==='finance'&&x[1]==='w1').length===4);
    await page.click('[data-a="fin:2"]');
    check('sale deep link', await page.locator('[data-a="order:o3"]').count()===1);

    // Cài đặt
    await page.click('.tab[data-tab="cai-dat"]');
    await page.waitForSelector('#cfg-main');
    await page.evaluate(() => document.querySelector('#toasts').replaceChildren());
    await page.screenshot({path:path.join(SHOTS,'settings-hub.png')});
    await page.click('#cfg-main summary');
    await page.waitForSelector('#form-settings');
    check('settings prefilled', (await page.inputValue('#s-name')) === 'Shop Mai' && (await page.inputValue('#s-bank')) === 'VCB');
    check('membership settings link', /Thành viên và quyền/.test(await page.innerText('main')) && (await page.locator('main input[type=email]').count()) === 0);
    w = await noHScroll(page); check('no horizontal scroll: Cài đặt', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    await page.screenshot({ path: path.join(SHOTS, 'cai-dat.png'), fullPage: true });
    await page.fill('#s-acc', '12ab');
    await page.click('#settings-save');
    check('validation error in Vietnamese', (await page.textContent('#settings-error')) === 'Số tài khoản chỉ gồm 6–20 chữ số.');
    await page.fill('#s-acc', '0123456789');
    await page.click('#settings-save');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'saveSettings'));
    check('saveSettings called with workspace id from the shop list', (await calls(page)).find((c) => c[0] === 'saveSettings')[1].workspaceId === 'w1');
    const writes = async () => (await calls(page)).filter(([name]) => name === 'setFxOverride').map(([,args]) => args);
    check('fx table shows pinned currencies immediately', await page.locator('#fx-CNY').count() === 1 && await page.locator('#fx-KRW').count() === 1);
    await page.click('#cfg-rate summary');
    await page.waitForSelector('#fx-CNY', {timeout: 3000});
    check('fx shows automatic and fixed rates', (await page.inputValue('#fx-USD')) === '25400' &&
      (await page.inputValue('#fx-CNY')) === '3650' && (await page.inputValue('#fx-JPY')) === '165,5');
    await page.fill('#fx-CNY', '3.950');
    await page.selectOption('#mode-USD', 'fixed');
    await page.fill('#fx-USD', '1,2,3');
    await page.fill('#fx-q', 'nhan dan');
    check('fx search retains unsaved edits', (await page.inputValue('#fx-CNY')) === '3.950');
    await page.click('#fx-save');
    check('fx invalid hidden row stops whole save', /USD/.test(await page.textContent('#fx-error')) && !(await writes()).length);
    await page.fill('#fx-q', '');
    await page.fill('#fx-USD', '25.400,5');
    await page.click('#fx-save');
    await page.waitForFunction(() => window.__calls.filter(([n]) => n === 'setFxOverride').length === 2);
    const batch = await writes();
    check('fx saves only changes to this shop', batch.every(x => x.workspaceId === 'w1') &&
      batch.some(x => x.code === 'CNY' && x.vndPerUnit === 3950) && batch.some(x => x.code === 'USD' && x.vndPerUnit === 25400.5));
    await page.selectOption('#mode-CNY', 'auto');
    await page.selectOption('#mode-USD', 'auto');
    await page.evaluate(() => { window.__STUB.failFx = 'USD'; });
    await page.click('#fx-save');
    check('fx distinguishes partial failure', /USD/.test(await page.innerText('#fx-error')) &&
      await page.inputValue('#fx-CNY') === '3600' && (await writes()).length === 4);
    await page.evaluate(() => { window.__STUB.failFx = null; });
    await page.click('#fx-save');
    check('fx retries only failed removal', (await writes()).length === 5 &&
      (await writes()).at(-1).code === 'USD' && (await writes()).at(-1).vndPerUnit === null);
    await page.fill('#s-tg', '-1001234567890');
    await page.click('#tg-test');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'telegramTest'));
    check('Gửi tin thử saves chat then calls telegramTest', (await calls(page)).map((c) => c[0]).join().includes('setFxOverride,setFxOverride,saveSettings,telegramTest'));
    const tgSave = (await calls(page)).filter((c) => c[0] === 'saveSettings').pop()[1];
    check('Gửi tin thử saves only telegram_chat_id', JSON.stringify(Object.keys(tgSave.settings)) === '["telegram_chat_id"]');
    check('no page errors', pageErrors.length === 0, pageErrors.join('; '));
    await page.evaluate(() => { localStorage.setItem('codi_active_workspace', 'w1'); window.__fireSignedOut(); });
    await page.waitForSelector('dialog#dlg-login[open]');
    check('SIGNED_OUT clears the shop key and shows login', (await page.evaluate(() => localStorage.getItem('codi_active_workspace'))) === null);
    await ctx.close();
  }
  // ---- order editor
  {
    const { ctx, page, pageErrors } = await open(data(), '#/don/moi');
    await page.waitForSelector('#ed-form');
    let w = await noHScroll(page);
    check('editor (new): no horizontal scroll', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    check('new: rate prefilled from shop override (CNY 3650), hint says so', (await page.inputValue('#ed-rate')) === '3650' && /tỷ giá riêng của shop/.test(await page.textContent('#ed-rate-hint')));
    check('new: default deposit 50% from settings', (await page.inputValue('[data-f="depositPct"]')) === '50');
    await page.fill('[data-f="customerName"]', 'Chị Lan');
    await page.fill('[data-it="0"][data-f="name"]', 'Áo khoác');
    await page.fill('[data-it="0"][data-f="unitPrice"]', '100');
    await page.fill('[data-it="0"][data-f="qty"]', '2');
    await page.fill('[data-it="0"][data-f="shipFee"]', '10');
    await page.fill('[data-it="0"][data-f="feeVal"]', '5000');
    check('item subtotal and totals computed (itemSubtotalVnd)', (await page.textContent('[data-sub="0"]')) === '776.500đ' && (await page.textContent('#sum-sale')) === '776.500đ' && (await page.textContent('#sum-dep')) === '388.250đ' && (await page.textContent('#sum-rem')) === '388.250đ' && (await page.textContent('#sum-profit')) === '10.000đ');
    await page.click('[data-act="add-item"]');
    check('add item renders item #2 with remove buttons', (await page.locator('#ed-items .item-card').count()) === 2 && (await page.locator('[data-act="rm-item"]').count()) === 2);
    await page.click('[data-act="rm-item"][data-it="1"]');
    check('remove item', (await page.locator('#ed-items .item-card').count()) === 1);
    // currency without any rate
    await page.selectOption('#ed-currency', 'AED');
    check('currency with no rate: empty field + ask owner to enter one', (await page.inputValue('#ed-rate')) === '' && /Chưa có tỷ giá cho AED/.test(await page.textContent('#ed-rate-hint')));
    await page.click('#ed-save');
    check('save blocked without a rate (no saveOrder call)', /tỷ giá/i.test(await page.textContent('#ed-error')) && !(await calls(page)).some((c) => c[0] === 'saveOrder'));
    await page.selectOption('#ed-currency', 'VND');
    check('VND forces rate 1 and disables the field', (await page.inputValue('#ed-rate')) === '1' && (await page.isDisabled('#ed-rate')));
    await page.selectOption('#ed-currency', 'CNY');
    check('back to CNY: prefilled again and enabled', (await page.inputValue('#ed-rate')) === '3650' && !(await page.isDisabled('#ed-rate')));
    await page.fill('[data-f="depositPct"]', '9');
    await page.click('#ed-save');
    check('deposit 9% rejected in Vietnamese', /10%/.test(await page.textContent('#ed-error')));
    await page.click('[data-act="pct"][data-pct="70"]');
    check('70% pill sets the field and recomputes', (await page.inputValue('[data-f="depositPct"]')) === '70' && (await page.textContent('#sum-dep')) === '543.550đ');
    await page.click('[data-act="pct"][data-pct="50"]');
    await page.click('[data-act="add-trk"]');
    await page.fill('#ed-trk [data-f="code"]', 'SF999');
    await page.fill('#ed-trk [data-f="carrier"]', 'SF Express');
    await page.screenshot({ path: path.join(SHOTS, 'editor-moi.png'), fullPage: true });
    w = await noHScroll(page); check('editor (new, filled): no horizontal scroll', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    const small = await page.$$eval('#editor .btn, #editor .pill, #editor .input, #editor .stepbtn', (n) => n.filter((x) => x.getBoundingClientRect().height && x.getBoundingClientRect().height < 44).length);
    check('editor touch targets >= 44px', small === 0, `${small} too small`);
    await page.click('#ed-save');
    await page.waitForSelector('#ed-more');
    const save = (await calls(page)).find((c) => c[0] === 'saveOrder')[1];
    check('saveOrder: workspace, create (expectedVersion null), snake_case payload', save.workspaceId === 'w1' && save.expectedVersion === null && save.order.order_code === 'CD-004' && save.order.sale_price === 776500 && save.order.profit === 10000 && save.order.exchange_rate === 3650 && save.order.deposit_pct === 50 && save.order.items.length === 1 && save.order.items[0].subtotal_vnd === 776500 && save.order.tracking[0].code === 'SF999', JSON.stringify(save.order).slice(0, 200));
    check('after create the URL is #/don/<new id> and history shows', page.url().endsWith('#/don/onew') && /Mai tạo đơn/.test(await page.innerText('[aria-label="Lịch sử"]')));
    check('no page errors (new)', pageErrors.length === 0, pageErrors.join('; '));
    await ctx.close();
  }
  {
    const { ctx, page, pageErrors } = await open(data(), '#/don/o1');
    await page.waitForSelector('#ed-form');
    check('edit: fields prefilled, XSS name stays text', (await page.inputValue('[data-f="customerName"]')).includes('<img src=x') && (await page.locator('#editor img').count()) === 0 && !(await page.evaluate(() => window.__xss)));
    check('edit: rate formatted vi-VN and enabled (not locked)', (await page.inputValue('#ed-rate')) === '3650' && !(await page.isDisabled('#ed-rate')));
    check('edit: history list in Vietnamese', /Linh đổi bước \(Đã xác nhận → Đang chuẩn bị \/ Đặt hàng\)/.test(await page.innerText('[aria-label="Lịch sử"]')) && /Mai tạo đơn/.test(await page.innerText('[aria-label="Lịch sử"]')));
    check('edit: open report card shown', (await page.locator('#ed-reports article.report').count()) === 1);
    check('edit: token never rendered in the page', !(await page.content()).includes('TOKEN-ABC'));
    await page.screenshot({ path: path.join(SHOTS, 'editor-o1.png'), fullPage: true });
    let w = await noHScroll(page); check('editor (edit): no horizontal scroll', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    // unsaved changes guard
    await page.fill('[data-f="eta"]', '10-14 ngày');
    await page.click('.stepbtn[data-step="2"]');
    await page.waitForSelector('.toast:has-text("thay đổi chưa lưu")');
    check('unsaved edits block actions with a message', !(await calls(page)).some((c) => c[0] === 'setStep'));
    // save with conflict -> banner, reload clears it
    await page.evaluate(() => { window.__STUB.conflict = true; });
    await page.click('#ed-save');
    await page.waitForSelector('#ed-conflict:not(.hidden)');
    check('ConflictError on save: reload prompt names the other owner', /Linh/.test(await page.textContent('#ed-conflict-text')) && (await page.getByRole('button', { name: 'Tải lại bản mới' }).isVisible()));
    await page.screenshot({ path: path.join(SHOTS, 'editor-conflict.png') });
    await page.evaluate(() => { window.__STUB.conflict = false; });
    await page.click('#ed-reload');
    await page.waitForFunction(() => document.querySelector('#ed-conflict')?.classList.contains('hidden') && document.querySelector('[data-f="eta"]').value === '7-10 ngày');
    check('reload prompt reloads the saved version', true);
    await page.fill('[data-f="eta"]', '10-14 ngày');
    await page.click('#ed-save');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'saveOrder').length === 2);
    const ed = (await calls(page)).filter((c) => c[0] === 'saveOrder')[1][1];
    check('edit save sends id + expectedVersion 1 + full items', ed.expectedVersion === 1 && ed.order.id === 'o1' && ed.order.eta === '10-14 ngày' && ed.order.items.length === 1 && !('vn_ship' in ed.order));
    await page.waitForSelector('#ed-more');
    // step 4 dialog
    await page.click('.stepbtn[data-step="4"]');
    await page.waitForSelector('dialog#dlg-ship[open]');
    check('step 4 opens "Phí ship nội địa VN" dialog', /Phí ship nội địa VN/.test(await page.textContent('#ship-title')));
    await page.screenshot({ path: path.join(SHOTS, 'ship-dialog.png') });
    await page.fill('#ship-amount', '');
    await page.click('#ship-submit');
    check('empty ship is rejected, no setStep call', /Nhập phí ship/.test(await page.textContent('#ship-error')) && !(await calls(page)).some((c) => c[0] === 'setStep'));
    await page.fill('#ship-amount', 'abc');
    await page.click('#ship-submit');
    check('garbage ship is rejected', /Nhập phí ship/.test(await page.textContent('#ship-error')));
    await page.fill('#ship-amount', '0');
    await page.click('#ship-submit');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'setStep'));
    const st = (await calls(page)).find((c) => c[0] === 'setStep')[1];
    check('0 is accepted: setStep(step 4, vnShip 0, expectedVersion)', st.step === 4 && st.vnShip === 0 && st.orderId === 'o1' && st.expectedVersion === 2, JSON.stringify(st));
    // step 2 without dialog
    await page.waitForSelector('#ed-more');
    await page.click('.stepbtn[data-step="3"]');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'setStep').length === 2);
    check('other steps call setStep directly with vnShip null', (await calls(page)).filter((c) => c[0] === 'setStep')[1][1].step === 3 && (await calls(page)).filter((c) => c[0] === 'setStep')[1][1].vnShip == null);
    // deposit floor
    await page.waitForSelector('#ed-more');
    await page.getByRole('button', { name: 'Xác nhận đã nhận cọc' }).click();
    await page.waitForSelector('dialog#dlg-confirm[open]');
    check('manual deposit dialog prefilled from the customer report (400000)', (await page.inputValue('#confirm-amount')) === '400000');
    await page.evaluate(() => { window.__STUB.floor = 15000; });
    await page.click('#confirm-submit');
    await page.waitForFunction(() => /thiếu/.test(document.getElementById('confirm-error').textContent));
    check('FloorError text in the editor dialog', (await page.textContent('#confirm-error')) === 'Khách chuyển thiếu 15.000đ để đủ cọc tối thiểu 10%' && await page.isVisible('#confirm-copy'));
    await page.screenshot({ path: path.join(SHOTS, 'editor-floor.png') });
    await page.click('#confirm-copy');
    check('shortfall message copied', /còn thiếu 15\.000đ/.test(await page.evaluate(() => navigator.clipboard.readText())));
    await page.evaluate(() => { window.__STUB.floor = 0; });
    await page.click('#confirm-submit');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'confirmDeposit' && c[1].orderId === 'o1' && c[1].amount === 400000));
    check('confirmDeposit uses order id + version', true);
    // share + rotate
    await page.waitForSelector('#ed-more');
    await page.getByRole('button', { name: 'Gửi link cho khách' }).click();
    await page.waitForSelector('.toast:has-text("Đã copy tin nhắn")');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('share message copied in the agreed wording', clip === `Chào <img src=x onerror="window.__xss=1">Lan, shop gửi link theo dõi đơn CD-001: https://shop.example/Codi/don/#TOKEN-ABC`, clip);
    await page.getByRole('button', { name: 'Đổi link' }).click();
    await page.waitForSelector('dialog#dlg-ask[open]');
    check('rotate asks first and explains the old link dies', /Link cũ sẽ ngừng hoạt động/.test(await page.textContent('#ask-text')));
    await page.screenshot({ path: path.join(SHOTS, 'doi-link.png') });
    await page.click('#ask-cancel');
    check('declining the rotate dialog calls nothing', !(await calls(page)).some((c) => c[0] === 'rotateCustomerLink'));
    await page.getByRole('button', { name: 'Đổi link' }).click();
    await page.click('#ask-ok');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'rotateCustomerLink'));
    check('confirming rotate calls rotateCustomerLink with the version', (await calls(page)).find((c) => c[0] === 'rotateCustomerLink')[1].expectedVersion === 2);
    // cancel order
    await page.waitForSelector('#ed-more');
    await page.getByRole('button', { name: 'Hủy đơn' }).click();
    await page.waitForSelector('dialog#dlg-ask[open]');
    await page.click('#ask-ok');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'cancelOrder'));
    check('cancel order asks, then calls cancelOrder', true);
    check('no page errors (edit)', pageErrors.length === 0, pageErrors.join('; '));
    await ctx.close();
  }
  {
    // ConflictError on action paths, ship lock message, in-flight disabling, unsaved guard, DUPLICATE_ORDER_CODE retry
    const { ctx, page } = await open(data(), '#/don/o1');
    await page.waitForSelector('#ed-more');
    check('step 0: no step button marked current', (await page.locator('.stepbtn[aria-current="step"]').count()) === 0);
    await page.evaluate(() => { window.__STUB.actionConflict = true; });
    await page.click('.stepbtn[data-step="3"]');
    await page.waitForSelector('.toast:has-text("Đơn vừa được Linh cập nhật — đã tải lại bản mới")');
    check('ConflictError on a step action: toast + reload (getOrder called again)', (await calls(page)).filter((c) => c[0] === 'getOrder').length >= 2);
    await page.evaluate(() => { window.__STUB.actionConflict = false; window.__STUB.shipLocked = true; });
    await page.waitForSelector('#ed-more');
    await page.click('.stepbtn[data-step="4"]');
    await page.fill('#ship-amount', '5000');
    await page.click('#ship-submit');
    await page.waitForFunction(() => /Phí ship đã khóa/.test(document.getElementById('ship-error').textContent));
    check('ORDER_LOCKED while saving ship shows the ship-specific message', true);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.__STUB.shipLocked = false; });
    // manual confirm without a customer report: neutral copy
    await page.evaluate(() => { window.__STUB.details.o1.open_reports = []; });
    await page.goto(`${base}/don-hang-staging/#/hom-nay`);
    await page.goto(`${base}/don-hang-staging/#/don/o1`);
    await page.waitForSelector('#ed-more');
    await page.getByRole('button', { name: 'Xác nhận đã nhận cọc' }).click();
    check('manual confirm without a report does not claim "khách báo"', !/khách báo/.test(await page.textContent('#confirm-summary')) && /gợi ý/.test(await page.textContent('#confirm-summary')), await page.textContent('#confirm-summary'));
    await page.keyboard.press('Escape');
    // unsaved-edit guard on the back link
    await page.fill('[data-f="eta"]', 'sửa dở');
    await page.click('a.back');
    await page.waitForSelector('dialog#dlg-ask[open]');
    check('back link with unsaved edits asks in a dialog and stays', /Bỏ thay đổi chưa lưu/.test(await page.textContent('#ask-title')) && page.url().endsWith('#/don/o1'));
    await page.click('#ask-cancel');
    check('"Không, quay lại" keeps the editor and the typed value', (await page.inputValue('[data-f="eta"]')) === 'sửa dở');
    await page.click('.tab[data-tab="cai-dat"]');
    await page.waitForSelector('dialog#dlg-ask[open]');
    await page.click('#ask-ok');
    await page.click('#cfg-main summary');
    await page.waitForSelector('#form-settings');
    check('confirming leaves through the tab bar', page.url().endsWith('#/cai-dat'));
    await ctx.close();
  }
  {
    const s = data(); s.dup = 1;
    const { ctx, page } = await open(s, '#/don/moi');
    await page.waitForSelector('#ed-form');
    await page.fill('[data-it="0"][data-f="unitPrice"]', '100');
    await page.click('#ed-save');
    await page.waitForSelector('#ed-more');
    const sv = (await calls(page)).filter((c) => c[0] === 'saveOrder').map((c) => c[1].order.order_code);
    check('DUPLICATE_ORDER_CODE on create retries once with the next code', JSON.stringify(sv) === '["CD-004","CD-005"]', sv.join());
    await ctx.close();
  }
  {
    const s = data(); s.dup = 2;
    const { ctx, page } = await open(s, '#/don/moi');
    await page.waitForSelector('#ed-form');
    await page.fill('[data-it="0"][data-f="unitPrice"]', '100');
    await page.click('#ed-save');
    await page.waitForFunction(() => /Mã đơn này đã có/.test(document.getElementById('ed-error').textContent));
    check('second duplicate shows "Mã đơn này đã có" and no more retries', (await calls(page)).filter((c) => c[0] === 'saveOrder').length === 2);
    await ctx.close();
  }
  {
    // locked order after deposit, then settlement, then completed
    const { ctx, page } = await open(data(), '#/don/o2');
    await page.waitForSelector('#ed-form');
    check('locked rate/currency/prices after payment', (await page.isDisabled('#ed-currency')) && (await page.isDisabled('#ed-rate')) && (await page.isDisabled('[data-it="0"][data-f="unitPrice"]')) && (await page.isDisabled('[data-f="depositPct"]')) && (await page.locator('[data-act="add-item"]').count()) === 0);
    check('item name/variant also locked (they would be silently dropped); customer fields editable', (await page.isDisabled('[data-it="0"][data-f="name"]')) && (await page.isDisabled('[data-it="0"][data-f="variant"]')) && !(await page.isDisabled('[data-f="customerName"]')) && /thông tin khách, ghi chú và mã vận đơn/.test(await page.innerText('[aria-label="Sản phẩm"]')) && !/sửa được tên món/.test(await page.innerText('[aria-label="Sản phẩm"]')));
    check('no settlement button until vn_ship is known', (await page.getByRole('button', { name: /Xác nhận thanh toán nốt/ }).count()) === 0 && /nhập phí ship nội địa VN/.test(await page.innerText('[aria-label="Thanh toán"]')));
    await page.fill('[data-f="notes"]', 'ghi chú mới');
    await page.click('#ed-save');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'saveOrder'));
    const sv = (await calls(page)).find((c) => c[0] === 'saveOrder')[1].order;
    check('locked save omits frozen fields (no ORDER_LOCKED/RATE_LOCKED on a name edit)', !['items', 'sale_price', 'profit', 'deposit_pct', 'currency', 'exchange_rate'].some((k) => k in sv) && sv.customer_name === 'Hương Trà' && sv.notes === 'ghi chú mới', Object.keys(sv).join());
    await page.screenshot({ path: path.join(SHOTS, 'editor-o2.png'), fullPage: true });
    await ctx.close();
  }
  {
    const { ctx, page } = await open(data(), '#/don/o4');
    await page.waitForSelector('#ed-form');
    const btn = page.getByRole('button', { name: /Xác nhận thanh toán nốt/ });
    check('step 4 button has aria-current="step", others do not', (await page.locator('.stepbtn[aria-current="step"]').count()) === 1 && (await page.getAttribute('.stepbtn[data-step="4"]', 'aria-current')) === 'step' && (await page.locator('.stepbtn[aria-pressed]').count()) === 0);
    check('settlement button shows the amount due (2.500.000 + 30.000 - 1.250.000)', (await btn.textContent()).includes('1.280.000đ'));
    await btn.click();
    await page.waitForSelector('dialog#dlg-confirm[open]');
    check('settlement dialog prefilled with the due amount', (await page.inputValue('#confirm-amount')) === '1280000' && /tất toán/.test(await page.textContent('#confirm-title')));
    await ctx.close();
  }
  {
    const { ctx, page } = await open(data(), '#/don/o3');
    await page.waitForSelector('#ed-form');
    check('completed order is read-only: no save, no actions', (await page.locator('#ed-save').count()) === 0 && (await page.isDisabled('[data-f="customerName"]')) && (await page.getByRole('button', { name: 'Hủy đơn' }).count()) === 0 && (await page.isDisabled('.stepbtn[data-step="1"]')));
    await ctx.close();
  }
  {
    const { ctx, page } = await open(data(), '#/don/khong-co');
    await page.waitForSelector('text=Không tìm thấy đơn');
    check('unknown order id shows a calm message', true);
    await ctx.close();
  }
  // Cross-page navigation with local substitutes for CDN and network requests.
  {
    const sample = data();
    sample.workspaces[0].shopName = 'Shop Mai';
    const { ctx, page, pageErrors } = await open(sample);
    await page.click('.codi-fin-link');
    await page.waitForSelector('.metric .amt');
    await page.screenshot({ path: path.join(SHOTS,'finance-report.png'), animations:'disabled' });
    await page.click('#tabbar [data-tab="cai-dat"]');
    await page.waitForSelector('#cfg-main');
    await page.screenshot({ path: path.join(SHOTS,'settings.png') });
    await page.addInitScript(() => { window.lucide = { createIcons(){} }; window.tailwind = {}; });
    await page.route('https://esm.sh/**', r => r.fulfill({ contentType:'text/javascript',
      headers: {'Access-Control-Allow-Origin':'*'}, body:`
        export function createClient() {
          return {
            auth: {getSession: async()=>({data:{session:{user:{email:'owner@example.test'},access_token:'mock'}}})},
            rpc: async name=>({data: ({
              my_studio_workspaces:[{workspace_id:'w1',shop_name:'Shop Mai',role:'owner'},{workspace_id:'w2',shop_name:'Shop Hai',role:'owner'}],
              studio_pricing:{name:'Shop Mai',rate:3950},
              request_studio_access:{status:'member',role:'owner'}
            })[name]||[]})
          };
        }` }));
    let studioState = null, approved = null;
    let connected=false, loginChannel='FB';
    await page.route('**/functions/v1/studio-connect',r=>{
      const input=r.request().postDataJSON();
      if(input.action==='connect:start')loginChannel=input.channel;
      const item={channel:loginChannel,account_id:'12345',name:loginChannel==='IG'?'@test.shop':'Shop Demo',verified_at:new Date().toISOString(),expires_at:new Date(Date.now()+30000).toISOString()};
      const state='stub-state';
      if(input.workspace_id==='w2' && input.action==='connect:list')
        return r.fulfill({headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'},json:{items:[],enabled:['IG']}});
      if(input.workspace_id!=='w1')return r.abort();
      if(input.action==='connect:finish' && input.state===state && input.code==='stub-code')connected=true;
      if(input.action==='connect:disconnect')connected=false;
      return r.fulfill({headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'},
        json:input.action==='connect:start'?{state,url:'https://www.facebook.com/v27.0/dialog/oauth?state='+state}:
          {name:item.name,items:connected?[item]:[],enabled:['FB','IG']}});
    });
    await page.route('https://www.facebook.com/v27.0/dialog/oauth*',r=>r.fulfill({
      status:302,headers:{Location:base+'/studio-staging/connect.html?code=stub-code&state=stub-state'}}));
    await page.route('**/functions/v1/studio-api',r=>{
      const body = r.request().postDataJSON();
      if (body?.action === 'save') studioState = body.state;
      if (body?.action === 'approve_post') approved = body;
      return r.fulfill({
      headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'},
      json:body?.action === 'approve_post' ? {status:'ok',message:'Đã lưu lịch'} :
        {state:studioState,posts:[],inbox:[],role:'owner',revision:1,social_ready:true}
      });
    });
    await page.click('.tab[data-tab="bai-dang"]');
    await page.waitForFunction(()=>document.querySelector('#studio-nav [aria-current]')?.dataset.tabBtn==='drafts');
    await page.evaluate(()=>window.switchTab('schedule'));
    check('schedule belongs to posts', (await page.locator('#studio-nav [aria-current]').getAttribute('data-tab-btn'))==='drafts');
    await page.click('#studio-nav [data-tab-btn="settings"]');
    await page.waitForSelector('#cfg-main');
    check('posts open shared settings',page.url().endsWith('/don-hang-staging/#/cai-dat'));
    await page.click('[href="../studio-staging/#/content"]');
    await page.waitForFunction(()=>document.getElementById('set-rate')?.value==='3950');
    check('Studio pricing comes from the shared shop',await page.inputValue('#set-shop-name')==='Shop Mai' &&
      await page.evaluate(()=>sessionStorage.getItem('codi_active_workspace'))==='w1');
    await page.click('#settings-back');
    await page.click('[href="../studio-staging/#/social"]');
    await page.waitForSelector('#social-panel:not([hidden])');
    await page.waitForSelector('#connect-fields:not(:disabled)');
    await page.selectOption('#connect-channel','Threads');
    check('unconfigured channel disabled',await page.isDisabled('#connect-submit'));
    await page.selectOption('#connect-channel','FB');
    await page.fill('#connect-target','12345');
    await page.click('#connect-submit');
    await page.waitForSelector('#connect-list strong',{timeout:6000});
    check('verified account shown, code removed', connected && page.url().endsWith('/#/social') &&
      await page.evaluate(()=>!sessionStorage.getItem('codi.connect.return')&&!sessionStorage.getItem('codi.connect.pending')));
    await page.evaluate(()=>window.switchToShop('w2'));
    await page.waitForFunction(()=>!document.getElementById('connect-fields').disabled &&
      document.getElementById('connect-list').textContent.includes('chưa có'),null,{timeout:5000});
    check('empty second shop loads its own connections',await page.isDisabled('#connect-submit'));
    await page.evaluate(()=>window.switchToShop('w1'));
    await page.waitForSelector('#connect-list strong',{timeout:5000});
    const beforeDialog=page.listeners('dialog');
    page.removeAllListeners('dialog');
    page.once('dialog',d=>d.accept());
    await page.click('#connect-list button:last-child');
    await page.waitForSelector('#connect-list strong',{state:'detached'});
    beforeDialog.forEach(handler=>page.on('dialog',handler));
    check('disconnected only from this workspace',!connected);
    await page.selectOption('#connect-channel','IG');
    await page.fill('#connect-target','@test.shop');
    await page.click('#connect-submit');
    await page.waitForSelector('#connect-list strong',{timeout:6000});
    check('Instagram Unified Login returns to the selected shop',
      loginChannel==='IG' && (await page.textContent('#connect-list strong')).includes('@test.shop'));
    const addLink = async (channel, name, url) => {
      await page.selectOption('#social-channel',channel);
      await page.fill('#social-name', name);
      await page.fill('#social-url', url);
      await page.click('#social-submit');
      await page.waitForFunction(()=>!document.querySelector('#social-fields').disabled);
    };
    await addLink('FB','CODI Nam','https://facebook.com/codi.men?ref=tracking');
    await addLink('FB','CODI Phụ kiện','facebook.com/codi.charm');
    await addLink('IG','CODI Nam','https://instagram.com/codi.men/?igsh=tracking');
    await addLink('Threads','CODI Nam','https://www.threads.net/@codi.men');
    check('social directory lists multiple pages',await page.locator('#social-list a').count()===4);
    await addLink('FB','Trùng','m.facebook.com/Codi.Men');
    check('duplicate refused', (await page.textContent('#social-feedback')).includes('trùng'));
    await addLink('FB','Nhầm trang','instagram.com/shop');
    check('wrong platform refused', (await page.textContent('#social-feedback')).includes('nền tảng'));
    await page.click("#social-cancel");
    await page.reload();
    await page.waitForSelector('#social-list a');
    check('manual links survive reload without tracking', await page.locator('#social-list a').count()===4 &&
      await page.locator('#social-list a').first().getAttribute('href')==='https://www.facebook.com/codi.men');
    await page.locator('[data-edit="1"]').click();
    await page.fill('#social-name','CODI Charm');
    await page.click('#social-submit');
    await page.waitForSelector('#social-list b:text("CODI Charm")');
    check('edit preserves platform', await page.locator('#social-list a').nth(1).getAttribute('href')==='https://www.facebook.com/codi.charm');
    const bounds=await page.locator('#social-panel').boundingBox();
    check('social manager fits phone width', bounds.x+ bounds.width<=390 && bounds.x>=0);
    await page.locator('#social-panel').screenshot({path:path.join(SHOTS,'social.png')});
    studioState.drafts=[{id:'multi',channels:['FB','IG'],caption:'Áo sơ mi',line:'Áo',
      scheduledTime:'2099-01-01 20:00',productIds:[],toneIndex:0}];
    await page.reload();
    await page.waitForSelector('#social-list a');
    await page.evaluate(()=>window.switchTab('drafts'));
    await page.waitForSelector('[data-target-url]');
    check('no implicit account selection', await page.locator('[data-target-url]:checked').count()===0);
    for(const input of await page.locator('[data-target-url]').all()) await input.check();
    await page.locator('#drafts-list .social-list').screenshot({path:path.join(SHOTS,'destinations.png')});
    await page.click('#btn-approve-multi');
    await page.waitForSelector('#btn-approve-multi',{state:'detached',timeout:5000});
    check('review sends two pages and one Instagram profile', approved?.target_urls.join('|')===
      'https://www.facebook.com/codi.men|https://www.facebook.com/codi.charm|https://www.instagram.com/codi.men');
    await page.evaluate(()=>window.switchTab('settings'));
    page.removeAllListeners('dialog');
    page.once('dialog', d=>d.accept());
    await page.locator('[data-remove="0"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#social-list a').length===3);
    check('removed only one account', (await page.locator('#social-list b').allTextContents()).join('|')==='CODI Charm|CODI Nam|CODI Nam');
    check('navigation has no page errors',pageErrors.length===0,pageErrors.join(' / '));
    await ctx.close();
  }
  // ---- two shops -> picker
  {
    const s = data(); s.workspaces = [{ id: 'w1', shopName: 'Shop A' }, { id: 'w2', shopName: '<i>Shop B</i>' }]; s.active = null;
    const { ctx, page } = await open(s);
    await page.waitForSelector('text=Chọn shop để làm việc');
    check('shop picker appears for 2 shops', (await page.locator('#picker button').count()) === 2);
    check('picker names are text', (await page.locator('#picker button').nth(1).textContent()) === '<i>Shop B</i>');
    const w = await noHScroll(page); check('no horizontal scroll: picker', w.sw <= w.iw);
    await page.screenshot({ path: path.join(SHOTS, 'chon-shop.png') });
    await page.locator('#picker button').nth(1).click();
    await page.waitForSelector('text=Xác nhận tiền vào');
    check('picking a shop stores it and enters the app', (await calls(page)).some((c) => c[0] === 'setActiveWorkspace' && c[1] === 'w2'));
    await ctx.close();
  }
  // ---- import from the old app (Task 9)
  {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const BIG = 'data:image/jpeg;base64,' + Buffer.alloc(6 * 1024 * 1024, 7).toString('base64');
    const mk = (id, code, extra = {}) => ({ id, orderCode: code, customerName: 'Khách ' + code, currency: 'CNY', exchangeRate: 3650, salePrice: 1000000, depositPct: 50, depositAmount: 500000,
      remainingAmount: 500000, vnShip: 0, profit: 0, status: 'deposited', trackingStep: 1, items: [{ name: 'Áo', variant: 'M', qty: 1, unitPrice: 100, subtotalVnd: 1000000, image: '' }], ...extra });
    const backup = { app: 'Codi', version: 1, settings: { shopName: 'Shop Cũ', bankId: 'MB', bankNumber: '99887766', bankOwner: 'A' },
      orders: [
        mk('ord_1', 'OLD-1', { items: [{ name: 'Áo', qty: 1, unitPrice: 100, subtotalVnd: 1000000, image: PNG }, { name: 'Quần', qty: 1, unitPrice: 1, subtotalVnd: 1, image: BIG }] }),
        mk('ord_2', 'OLD-2', { customerName: XSS, items: [] , depositPct: undefined }),
        mk('ord_3', 'OLD-2', { currency: 'ZZZ', exchangeRate: 0 }),
        mk('ord_4', 'OLD-4', { salePrice: 1230001, depositAmount: 615000 }),
      ] };
    const fixture = path.join(SHOTS, 'legacy-backup.json');
    fs.writeFileSync(fixture, JSON.stringify(backup));
    const badFile = path.join(SHOTS, 'legacy-bad.json');
    fs.writeFileSync(badFile, '{"orders": [1,2');

    const s = data();
    s.importResult = { inserted: 3, skipped: 2, skipped_reasons: [{ legacy_id: 'ord_4', order_code: 'OLD-4', reason: 'ALREADY_IMPORTED' }, { legacy_id: 'ord_3', order_code: 'OLD-2-2', reason: 'DUPLICATE_ORDER_CODE' }],
      warnings: [{ legacy_id: 'ord_2', order_code: XSS, code: 'DEPOSIT_OUT_OF_RANGE', message: '<img src=x onerror="window.__xss=2">' }, { legacy_id: 'ord_9', order_code: 'N', code: 'BRAND_NEW', message: 'english' }] };
    s.importSeq = [s.importResult, { inserted: 1, skipped: 0, skipped_reasons: [], warnings: [] }];
    const { ctx, page, pageErrors } = await open(s);
    await page.waitForSelector('#fab');
    await page.click('.tab[data-tab="cai-dat"]');
    await page.click('#cfg-import summary');
    await page.waitForSelector('#imp-local');
    const sizes = await page.evaluate(() => ['imp-local', 'imp-file-btn'].map((id) => document.getElementById(id).getBoundingClientRect().height));
    check('import buttons are >= 44px tall', sizes.every((h) => h >= 44), sizes.join(','));
    check('import buttons have the Vietnamese labels', (await page.textContent('#imp-local')) === 'Chuyển đơn từ máy này' && (await page.textContent('#imp-file-btn')) === 'Nhập file sao lưu (.json)');

    // this browser has no old data
    await page.click('#imp-local');
    check('no old data on this browser: calm Vietnamese message, nothing sent', /Không tìm thấy đơn nào của app cũ/.test(await page.textContent('#imp-result')) && !(await calls(page)).some((c) => c[0] === 'importLegacyOrders'));
    // broken storage
    await page.evaluate(() => localStorage.setItem('codi_app_orders_v1', '{oops'));
    await page.click('#imp-local');
    check('corrupt old data: Vietnamese message', /bị hỏng/.test(await page.textContent('#imp-result')));
    await page.evaluate(() => localStorage.removeItem('codi_app_orders_v1'));
    // malformed file
    await page.setInputFiles('#imp-file', badFile);
    await page.waitForFunction(() => /không phải JSON hợp lệ/.test(document.getElementById('imp-result').textContent));
    check('malformed backup file: Vietnamese error, nothing sent', !(await calls(page)).some((c) => c[0] === 'importLegacyOrders'));

    // good backup file
    await page.setInputFiles('#imp-file', fixture);
    await page.waitForFunction(() => /Đã chuyển 4 đơn/.test(document.getElementById('imp-result').textContent), null, { timeout: 30000 });
    const res = await page.innerText('#imp-result');
    check('summary "Đã chuyển 4 đơn, bỏ qua 1 đơn (1 đã có từ trước)"', /Đã chuyển 4 đơn, bỏ qua 1 đơn \(1 đã có từ trước\)/.test(res), res.slice(0, 120));
    const impCalls = (await calls(page)).filter((c) => c[0] === 'importLegacyOrders').map((c) => c[1]);
    check('I5: duplicate-code order resent once with a suffixed code', impCalls.length === 2 && impCalls[1].orders.length === 1 && impCalls[1].orders[0].legacy_id === 'ord_3' && /^OLD-2-2-\d+$/.test(impCalls[1].orders[0].order_code));
    check('I5: rename reported in Vietnamese', /mã trùng với một đơn đã có trong shop, đổi thành OLD-2-2-/.test(res));
    const imp = (await calls(page)).find((c) => c[0] === 'importLegacyOrders')[1];
    check('payload uses snake_case and the active shop', imp.workspaceId === 'w1' && imp.orders.length === 4 && imp.orders[0].legacy_id === 'ord_1' && imp.orders[0].deposit_amount === 500000 && imp.orders[0].order_code === 'OLD-1' && !('depositAmount' in imp.orders[0]));
    check('duplicate code renamed, odd currency kept, floor lifted', imp.orders[2].order_code === 'OLD-2-2' && imp.orders[2].currency === 'ZZZ' && imp.orders[3].deposit_amount === 615001);
    const ups = (await calls(page)).filter((c) => c[0] === 'uploadOrderImage').map((c) => c[1]);
    check('small image uploaded under the shop, >5MB skipped', ups.length === 1 && ups[0].workspaceId === 'w1' && ups[0].contentType === 'image/png' && /^[A-Za-z0-9._-]+\.png$/.test(ups[0].name));
    check('image data urls never reach the RPC', !JSON.stringify(imp.orders).includes('base64') && /orders\//.test(imp.orders[0].items[0].image_path) && imp.orders[0].items[1].image_path === undefined);
    check('image warning (>5 MB) shown', /lớn hơn 5 MB/.test(res));
    check('mapper warnings shown (dup code, currency, deposit pct)', /OLD-2-2/.test(res) && /ZZZ/.test(res) && /thiếu tỷ lệ cọc/.test(res));
    check('server warnings shown in Vietnamese, unknown code tolerated', /thấp hơn 50%/.test(res) && /Đơn N: máy chủ đã điều chỉnh/.test(res));
    check('I2: items carry fee_type/fee_val so the editor reproduces the subtotal', imp.orders[0].items[0].fee_type === 'vnd' && imp.orders[0].items[0].fee_val >= 0 && imp.orders[0].created_at === undefined);
    check('XSS in warnings is inert text', (await page.evaluate(() => window.__xss)) === undefined && (await page.locator('#imp-result img').count()) === 0);
    const saved = (await calls(page)).find((c) => c[0] === 'saveSettings' && c[1].settings.bank_number);
    check('shop info already filled is left alone', !saved);
    const w = await noHScroll(page); check('no horizontal scroll: import result', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    await page.locator('#import').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'nhap-don-cu.png'), fullPage: true });

    // idempotent re-run: server says everything already imported
    await page.evaluate(() => { window.__STUB.importResult = { inserted: 0, skipped: 4, skipped_reasons: [], warnings: [] }; });
    await page.setInputFiles('#imp-file', fixture);
    await page.waitForFunction(() => /Không có đơn mới/.test(document.getElementById('imp-result').textContent), null, { timeout: 30000 });
    check('re-run: clear "no new orders" message', /4 đơn đã có/.test(await page.textContent('#imp-result')));

    // I7: a retriable upload failure keeps the order out of the import and says so
    await page.evaluate(() => { window.__STUB.uploadFail = true; window.__STUB.importSeq = [{ inserted: 3, skipped: 0, skipped_reasons: [], warnings: [] }]; });
    await page.setInputFiles('#imp-file', fixture);
    await page.waitForFunction(() => /lỗi tải ảnh/.test(document.getElementById('imp-result').textContent), null, { timeout: 30000 });
    const sent = (await calls(page)).filter((c) => c[0] === 'importLegacyOrders').pop()[1].orders;
    check('I7: order whose image upload failed is not sent', sent.length === 3 && !sent.some((o) => o.order_code === 'OLD-1'));
    check('I7: reported as not transferred, run again', /Đơn OLD-1: chưa chuyển vì lỗi tải ảnh, hãy chạy lại/.test(await page.innerText('#imp-result')) && /1 lỗi tải ảnh/.test(await page.innerText('#imp-result')));
    await page.evaluate(() => { window.__STUB.uploadFail = false; });

    // file size cap
    const huge = path.join(SHOTS, 'legacy-huge.json'); fs.writeFileSync(huge, Buffer.alloc(21 * 1024 * 1024, 32));
    const before = (await calls(page)).filter((c) => c[0] === 'importLegacyOrders').length;
    await page.setInputFiles('#imp-file', huge);
    await page.waitForFunction(() => /quá lớn/.test(document.getElementById('imp-result').textContent));
    check('file over 20 MB rejected in Vietnamese, nothing sent', /trên 20 MB/.test(await page.textContent('#imp-result')) && (await calls(page)).filter((c) => c[0] === 'importLegacyOrders').length === before);

    // this browser has old data: localStorage path
    await page.evaluate((o) => { window.__STUB.importResult = { inserted: 1, skipped: 0, skipped_reasons: [], warnings: [] }; localStorage.setItem('codi_app_orders_v1', JSON.stringify(o)); }, [mk('ls_1', 'LS-1')]);
    await page.click('#imp-local');
    await page.waitForFunction(() => /Đã chuyển 1 đơn/.test(document.getElementById('imp-result').textContent));
    check('"Chuyển đơn từ máy này" reads localStorage and imports', (await calls(page)).filter((c) => c[0] === 'importLegacyOrders').pop()[1].orders[0].legacy_id === 'ls_1');

    // partial failure
    await page.evaluate(() => { window.__STUB.importFail = { inserted: 200, skipped: 2, skipped_reasons: [], warnings: [{ code: 'VN_SHIP_DEFAULTED', order_code: 'P-1' }] }; });
    await page.click('#imp-local');
    await page.waitForFunction(() => /trước khi gặp lỗi/.test(document.getElementById('imp-result').textContent));
    const pr = await page.innerText('#imp-result');
    check('partial failure: counts once, error text, can re-run safely', (pr.match(/200/g) || []).length === 1 && /Đã chuyển 200\/1 đơn trước khi gặp lỗi/.test(pr) && /không bị nhân đôi/.test(pr) && /Dữ liệu gửi lên không hợp lệ/.test(pr) && /Đơn P-1/.test(pr));
    check('buttons usable again after failure', !(await page.isDisabled('#imp-local')) && !(await page.isDisabled('#imp-file-btn')));
    check('no page errors (import)', pageErrors.length === 0, pageErrors.join('; '));
    await ctx.close();
  }
  // ---- import fills empty shop info and the form shows it (I6)
  {
    const s = data();
    s.settings = { shop_name: '', shop_phone: '', bank_id: '', bank_number: '', bank_owner: '', deposit_policy: '', default_deposit_pct: 50, telegram_chat_id: '' };
    s.importResult = { inserted: 1, skipped: 0, skipped_reasons: [], warnings: [] };
    const file = path.join(SHOTS, 'legacy-shop.json');
    fs.writeFileSync(file, JSON.stringify({ app: 'Codi', version: 1, settings: { shopName: 'Shop Cũ', shopPhone: '0909 111 222', bankId: 'MB', bankNumber: '9988 7766', bankOwner: 'NGUYEN A', depositPolicy: 'Cọc 50%' },
      orders: [{ id: 'z1', orderCode: 'Z-1', currency: 'VND', exchangeRate: 1, salePrice: 1000, depositPct: 50, status: 'pending', items: [] }] }));
    const { ctx, page, pageErrors } = await open(s);
    await page.waitForSelector('#fab');
    await page.click('.tab[data-tab="cai-dat"]');
    await page.click('#cfg-import summary');
    await page.waitForSelector('#imp-local');
    await page.click('#cfg-main summary');
    await page.click('#cfg-rate summary');
    check('I6 setup: shop fields start empty', (await page.inputValue('#s-acc')) === '' && (await page.inputValue('#s-name')) === '');
    await page.fill('#fx-CNY', '3980');
    await page.setInputFiles('#imp-file', file);
    await page.waitForFunction(() => document.getElementById('s-acc') && document.getElementById('s-acc').value === '99887766', null, { timeout: 15000 });
    check('fx unsaved rates survive importing missing shop fields', await page.inputValue('#fx-CNY') === '3980');
    check('I6: form inputs show the imported shop info', (await page.inputValue('#s-name')) === 'Shop Cũ' && (await page.inputValue('#s-phone')) === '0909 111 222' && (await page.inputValue('#s-bank')) === 'MB' && (await page.inputValue('#s-owner')) === 'NGUYEN A' && (await page.inputValue('#s-policy')) === 'Cọc 50%');
    check('I6: header shows the imported shop name', (await page.textContent('#shop-name')) === 'Shop Cũ');
    check('I6: import result still visible after the re-render', /Đã chuyển 1 đơn/.test(await page.innerText('#imp-result')));
    const fill = (await calls(page)).find((c) => c[0] === 'saveSettings')[1].settings;
    check('I6: saved bank number normalised to digits', fill.bank_number === '99887766' && fill.bank_id === 'MB');
    await page.click('#settings-save');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'saveSettings').length === 2);
    const again = (await calls(page)).filter((c) => c[0] === 'saveSettings')[1][1].settings;
    check('I6: a later "Lưu cài đặt" keeps the imported values', again.shop_name === 'Shop Cũ' && again.bank_number === '99887766' && again.bank_owner === 'NGUYEN A');
    check('no page errors (shop fill)', pageErrors.length === 0, pageErrors.join('; '));
    await ctx.close();
  }
  // ---- zero shops
  {
    const s = data(); s.workspaces = [];
    const { ctx, page } = await open(s);
    await page.waitForSelector('text=Tài khoản chưa thuộc shop nào');
    check('zero shops shows the calm message + sign-out', await page.isVisible('#btn-signout'));
    await page.screenshot({ path: path.join(SHOTS, 'khong-shop.png') });
    await ctx.close();
  }
  // ---- logged out
  {
    const s = data(); s.loggedIn = false;
    const { ctx, page } = await open(s);
    await page.waitForSelector('dialog#dlg-login[open]');
    await page.keyboard.press('Escape');
    check('login dialog cannot be dismissed while signed out', await page.locator('dialog#dlg-login[open]').count() === 1);
    await page.fill('#login-email', 'mai@example.com');
    await page.click('#login-submit');
    await page.waitForFunction(() => /Kiểm tra email/.test(document.getElementById('login-status').textContent));
    check('login sends magic link via signIn(email)', (await calls(page)).some((c) => c[0] === 'signIn' && c[1] === 'mai@example.com'));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(results.join('\n'));
console.log(`\nScreenshots: ${SHOTS}`);
console.log(failures ? `\n${failures} FAILED` : '\nAll e2e checks passed');
process.exit(failures ? 1 : 0);
