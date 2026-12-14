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
export const todayCounts = async () => S().counts;
export const listOpenReports = async () => S().reports.filter((r) => !S().dismissed?.includes(r.id));
export const getSettings = async () => S().settings;
export const getFxData = async () => S().fx;
export const subscribe = async () => () => {};
export const dismissReport = async (a) => { log('dismissReport', a); (S().dismissed ??= []).push(a.reportId); };
export const confirmDeposit = async (a) => { log('confirmDeposit', a); if (S().floor) throw new FloorError({ shortBy: S().floor }); };
export const confirmSettlement = async (a) => { log('confirmSettlement', a); };
export const saveSettings = async (a) => { log('saveSettings', a); };
export const setFxOverride = async (a) => { log('setFxOverride', a); };
export const telegramTest = async (id) => { log('telegramTest', id); };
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
  settings: { shop_name: 'Shop Mai', shop_phone: '0909000111', bank_id: 'VCB', bank_number: '0123456789', bank_owner: 'NGUYEN THI MAI', deposit_policy: 'Cọc tối thiểu 50%, không hoàn cọc khi hủy.', default_deposit_pct: 50, telegram_chat_id: '' },
  fx: { rates: { CNY: 3600, USD: 25400, JPY: 170 }, overrides: { CNY: 3650, JPY: 165.5 } },
});

let failures = 0;
const results = [];
function check(name, ok, extra = '') { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failures++; }

const browser = await chromium.launch();
async function open(stub, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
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
    check('tab bar has four items, Bài đăng -> studio', tabs.length === 4 && tabs[2] === 'Bài đăng>../studio-staging/', tabs.join(' | '));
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
    check('FloorError text', (await page.textContent('#confirm-error')) === 'Khách chuyển thiếu 15.000đ để đủ cọc 50%', await page.textContent('#confirm-error'));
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
    await page.waitForSelector('text=Trình sửa đơn (sắp có)');
    check('card tap opens #/don/<id> placeholder', page.url().endsWith('#/don/o2'));
    await page.goto(`${base}/don-hang-staging/#/hom-nay`);
    await page.waitForSelector('#fab');
    await page.click('#fab');
    await page.waitForSelector('text=Trình sửa đơn (sắp có)');
    check('"+ Lên đơn mới" opens editor placeholder', true);

    // Cài đặt
    await page.click('.tab[data-tab="cai-dat"]');
    await page.waitForSelector('#form-settings');
    check('settings prefilled', (await page.inputValue('#s-name')) === 'Shop Mai' && (await page.inputValue('#s-bank')) === 'VCB');
    check('members note, no invite form', /mời qua Codi Studio/.test(await page.innerText('main')) && (await page.locator('main input[type=email]').count()) === 0);
    w = await noHScroll(page); check('no horizontal scroll: Cài đặt', w.sw <= w.iw, `${w.sw}<=${w.iw}`);
    await page.screenshot({ path: path.join(SHOTS, 'cai-dat.png'), fullPage: true });
    await page.fill('#s-acc', '12ab');
    await page.click('#settings-save');
    check('validation error in Vietnamese', (await page.textContent('#settings-error')) === 'Số tài khoản chỉ gồm 6–20 chữ số.');
    await page.fill('#s-acc', '0123456789');
    await page.click('#settings-save');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'saveSettings'));
    check('saveSettings called with workspace id from the shop list', (await calls(page)).find((c) => c[0] === 'saveSettings')[1].workspaceId === 'w1');
    await page.fill('#fx-q', 'nhan dan');
    await page.click('.fxitem[data-code="CNY"]');
    check('fx shows auto rate and override', /3\.600/.test(await page.textContent('#fx-auto')) && (await page.inputValue('#fx-val')) === '3650');
    await page.fill('#fx-val', '1,2,3');
    await page.click('#fx-save');
    check('malformed fx rate rejected in Vietnamese', /không hợp lệ/.test(await page.textContent('#fx-error')) && !(await calls(page)).some((c) => c[0] === 'setFxOverride'));
    await page.fill('#fx-val', '25.400,5');
    await page.click('#fx-save');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'setFxOverride'));
    check('fx "25.400,5" saved as 25400.5', (await calls(page)).find((c) => c[0] === 'setFxOverride')[1].vndPerUnit === 25400.5);
    await page.fill('#fx-val', '');
    await page.click('#fx-save');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'setFxOverride').length === 2);
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'setFxOverride'));
    check('empty fx value removes override (null)', (await calls(page)).filter((c) => c[0] === 'setFxOverride')[1][1].vndPerUnit === null);
    await page.fill('#s-tg', '-1001234567890');
    await page.click('#tg-test');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'telegramTest'));
    check('Gửi tin thử saves chat then calls telegramTest', (await calls(page)).map((c) => c[0]).join().includes('setFxOverride,setFxOverride,saveSettings,telegramTest'));
    await page.fill('#fx-q', 'JPY');
    await page.click('.fxitem[data-code="JPY"]');
    check('fractional override prefilled vi-VN', (await page.inputValue('#fx-val')) === '165,5', await page.inputValue('#fx-val'));
    await page.click('#fx-save');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'setFxOverride').length === 3);
    check('unchanged fractional override re-saves 165.5 without error', (await calls(page)).filter((c) => c[0] === 'setFxOverride')[2][1].vndPerUnit === 165.5 && (await page.textContent('#fx-error')) === '');
    const tgSave = (await calls(page)).filter((c) => c[0] === 'saveSettings').pop()[1];
    check('Gửi tin thử saves only telegram_chat_id', JSON.stringify(Object.keys(tgSave.settings)) === '["telegram_chat_id"]');
    check('no page errors', pageErrors.length === 0, pageErrors.join('; '));
    await page.evaluate(() => { localStorage.setItem('codi_active_workspace', 'w1'); window.__fireSignedOut(); });
    await page.waitForSelector('dialog#dlg-login[open]');
    check('SIGNED_OUT clears the shop key and shows login', (await page.evaluate(() => localStorage.getItem('codi_active_workspace'))) === null);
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
