// E2E for the customer page don/ at 390px. order-link is stubbed at network level (page.route), external hosts are
// aborted. The page loads the REAL vendored don/vendor/qrcode.min.js, and the drawn QR is decoded back with jsQR and
// compared with the payload, so a missing or broken library fails the run.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { vietQrPayload, transferNote, depositFor } from '../shared/money.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const jsQR = require('jsqr');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.E2E_SHOTS || path.join(process.env.TMPDIR || '/tmp', 'codi-e2e-customer');
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__img.svg') {
    res.writeHead(200, { 'content-type': MIME['.svg'] });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112"><rect width="112" height="112" fill="#c7d2fe"/><circle cx="56" cy="56" r="28" fill="#4f46e5"/></svg>');
    return;
  }
  let p = path.normalize(decodeURIComponent(url.pathname));
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const TOKEN = 'T'.repeat(43);
const MSG = 'Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.';
const img = base + '/__img.svg';

const qrFor = (amount, kind, code = 'CD-001', name = 'Hương Trà') => {
  const note = transferNote(code, name, kind === 'settlement' ? 'TT' : 'COC');
  return { payload: vietQrPayload({ bankId: 'VCB', accountNumber: '0123456789', amount, note }), note };
};
const view = (over = {}) => ({
  shopName: 'Codi Shop', orderCode: 'CD-001', customerName: 'Hương Trà',
  items: [
    { name: 'Áo khoác lông cừu dáng dài', variant: 'Be / M', qty: 2, subtotalVnd: 800000, imageUrl: img },
    { name: 'Túi xách', variant: '', qty: 1, subtotalVnd: 430001, imageUrl: null },
  ],
  total: 1230001, step: 0, tracking: [], depositPct: 50, paid: { deposit: 0, settlement: 0 }, vnShip: null,
  due: 615001, dueKind: 'deposit', qr: qrFor(615001, 'deposit'),
  policy: 'Cọc tối thiểu 50% tổng đơn. Đơn đã đặt hàng thì không hoàn cọc khi hủy.', status: 'pending', reportOpen: false, ...over,
});

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); };

let state; // { mode, view, calls[] }
const browser = await chromium.launch();
try {
  async function open(mode, v, hash = '#' + TOKEN, opts = {}) {
    state = { mode, view: v, calls: [] };
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const logs = [];
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
    const external = [];
    await page.route((u) => !['127.0.0.1', 'localhost'].includes(u.hostname) && !u.hostname.endsWith('supabase.co'), (r) => { external.push(new URL(r.request().url()).hostname); return r.abort(); });
    if (opts.noQrLib) await page.route('**/don/vendor/qrcode.min.js', (r) => r.abort());
    page.__external = external;
    await page.route('https://eacmockbnbtamfsxrmmc.supabase.co/functions/v1/order-link', async (r) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const body = JSON.parse(r.request().postData() || '{}');
      state.calls.push({ ...body, token: body.token === TOKEN ? '<TOKEN>' : body.token, cache: r.request().headers()['cache-control'] });
      if (state.mode === 'offline') return r.abort('failed');
      if (state.mode === '404') return r.fulfill({ status: 404, headers: cors, contentType: 'application/json', body: JSON.stringify({ message: MSG }) });
      if (body.action === 'choose_deposit' && state.mode === 'live') {
        state.view = { ...state.view, depositPct: body.pct, due: depositFor(state.view.total, body.pct), qr: qrFor(depositFor(state.view.total, body.pct), 'deposit') };
      }
      if (body.action === 'report_transfer' && state.mode === 'live') {
        await new Promise((x) => setTimeout(x, 300));
        state.view = { ...state.view, reportOpen: true };
      }
      return r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(state.view) });
    });
    await page.goto(`${base}/don/index.html${hash}`);
    return { page, ctx, logs };
  }
  const noHScroll = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  const small = (page) => page.$$eval('button', (n) => n.filter((x) => { const r = x.getBoundingClientRect(); return r.width && r.height && r.height < 44; }).map((x) => x.textContent.trim()));
  // Reads the drawn QR back through a canvas and decodes it with jsQR.
  async function decodeQr(page) {
    const d = await page.evaluate(async () => {
      const im = document.querySelector('img.qr');
      await im.decode();
      const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height);
      return { w: c.width, h: c.height, data: Array.from(px.data) };
    });
    const r = jsQR(Uint8ClampedArray.from(d.data), d.w, d.h);
    return r ? r.data : null;
  }
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  async function layout(page, label) {
    const w = await noHScroll(page);
    check(`${label}: no horizontal scroll`, w.sw <= w.iw, `${w.sw}>${w.iw}`);
    const s = await small(page);
    check(`${label}: buttons >= 44px`, s.length === 0, s.join('|'));
  }

  // 1. waiting deposit, live stub
  {
    const { page, ctx, logs } = await open('live', view());
    await page.waitForSelector('img.qr[src^="data:image/png"]');
    check('token stays in the fragment', page.url().endsWith('#' + TOKEN), page.url());
    check('drawn QR decodes to the VietQR payload', (await decodeQr(page)) === state.view.qr.payload);
    check('no third-party requests except web fonts', page.__external.every((h) => /^fonts\.g(oogleapis|static)\.com$/.test(h)), page.__external.join(','));
    check('token is not written into the DOM', !(await page.content()).includes(TOKEN));
    check('request carries the token in the POST body only (no-store is asserted in unit tests)', state.calls[0].token === '<TOKEN>' && state.calls[0].action === 'view');
    check('page meta noindex + no-referrer', (await page.getAttribute('meta[name=robots]', 'content')) === 'noindex' && (await page.getAttribute('meta[name=referrer]', 'content')) === 'no-referrer');
    await layout(page, 'waiting deposit');
    await shot(page, '1-cho-coc');
    const qr1 = await page.getAttribute('img.qr', 'src');
    await page.click('[data-pct="70"]');
    await page.waitForFunction(() => document.querySelector('[data-pct="70"]')?.getAttribute('aria-pressed') === 'true');
    await page.waitForSelector('img.qr[src^="data:image/png"]');
    const t = await page.innerText('.due-amt');
    const dec = await decodeQr(page);
    check('70% updates amount (861.001đ) and the QR payload amount', t === '861.001đ' && (await page.getAttribute('img.qr', 'src')) !== qr1 && dec === state.view.qr.payload && /5406861001/.test(dec), `${t} ${dec}`);
    check('choose_deposit sent pct 70', state.calls.some((c) => c.action === 'choose_deposit' && c.pct === 70));
    await shot(page, '2-cho-coc-70');
    // report: double click => one request, button text changes
    const rb = page.getByRole('button', { name: 'Tôi đã chuyển khoản' });
    await rb.dblclick();
    await page.getByRole('button', { name: 'Đã báo shop, chờ shop xác nhận' }).waitFor();
    check('double tap sends a single report_transfer', state.calls.filter((c) => c.action === 'report_transfer').length === 1);
    check('report button disabled afterwards', await page.getByRole('button', { name: 'Đã báo shop, chờ shop xác nhận' }).isDisabled());
    await layout(page, 'report open');
    await shot(page, '3-da-bao');
    // reload: the fragment is still there, so the order comes back
    const before = state.calls.length;
    await page.reload();
    await page.waitForSelector('.pay');
    check('reload re-fetches the order and does not show the 404 message', state.calls.length > before && state.calls[state.calls.length - 1].action === 'view' && !(await page.innerText('#app')).includes('Link không còn hiệu lực'));
    check('no token or console output leaks', logs.every((l) => !l.includes(TOKEN)), logs.join('|'));
    await ctx.close();
  }

  // 2. deposit paid, step 2, tracking, hostile names
  {
    const evil = '<img src=x onerror="window.__xss=1">';
    const { page, ctx } = await open('static', view({
      step: 2, status: 'deposited', paid: { deposit: 615001, settlement: 0 }, due: 0, dueKind: null, qr: null,
      tracking: [{ leg: 'cn', code: 'SF1234567890', carrier: 'SF Express' }, { leg: 'intl', code: 'VN99887766', carrier: '' }],
      customerName: evil,
    }));
    await page.waitForSelector('ol.timeline');
    check('hostile name rendered as text, no script ran', (await page.locator('.hello').textContent()).includes('<img src=x') && !(await page.evaluate(() => window.__xss)) && (await page.locator('.hello img').count()) === 0);
    check('5 timeline steps, step 2 current', (await page.locator('ol.timeline li').count()) === 5 && (await page.locator('li[data-state=current]').innerText()).includes('Đang chuẩn bị'));
    check('no deposit chooser, no QR once deposit is paid', (await page.locator('[data-pct]').count()) === 0 && (await page.locator('img.qr').count()) === 0);
    await layout(page, 'deposit paid step 2');
    await shot(page, '4-da-coc-buoc-2');
    await ctx.close();
  }

  // 3. settlement at step 4
  {
    const { page, ctx } = await open('static', view({
      total: 1000000, step: 4, status: 'deposited', paid: { deposit: 500000, settlement: 0 }, vnShip: 145000, due: 645000, dueKind: 'settlement', qr: qrFor(645000, 'settlement'),
      tracking: [{ leg: 'vn', code: 'GHN123456', carrier: 'GHN' }],
    }));
    await page.waitForSelector('img.qr[src^="data:image/png"]');
    const t = await page.innerText('#app');
    check('settlement shows Phí ship and 645.000đ and TT note', /Phí ship/.test(t) && /645\.000đ/.test(t) && /TT CD-001/.test(t));
    await layout(page, 'settlement');
    await shot(page, '5-tat-toan');
    await ctx.close();
  }

  // 4. completed / cancelled
  for (const [st, name, re] of [['completed', '6-hoan-tat', /Đơn đã hoàn tất/], ['cancelled', '7-da-huy', /Đơn đã hủy/]]) {
    const { page, ctx } = await open('static', view({ status: st, step: 4, vnShip: 0, paid: { deposit: 615001, settlement: 614999 }, due: 0, dueKind: null, qr: null }));
    await page.waitForSelector('.banner');
    check(`${st}: banner`, re.test(await page.innerText('#app')));
    await layout(page, st);
    await shot(page, name);
    await ctx.close();
  }

  // 5. invalid link (404) and missing hash
  {
    const { page, ctx } = await open('404', null);
    await page.waitForSelector('.notice');
    check('404 shows only the server message', (await page.innerText('#app')).trim() === MSG && (await page.locator('#app button, #app img').count()) === 0);
    await shot(page, '8-link-het-han');
    await ctx.close();
    const m = await open('static', view(), '');
    await m.page.waitForSelector('.notice');
    check('no token: same message, no request sent', (await m.page.innerText('#app')).trim() === MSG && state.calls.length === 0);
    await m.ctx.close();
  }

  // 6. offline then retry
  {
    const { page, ctx } = await open('offline', null);
    await page.getByRole('button', { name: 'Thử lại' }).waitFor();
    check('offline state offers retry, no token shown', /Không kết nối được/.test(await page.innerText('#app')) && !(await page.content()).includes(TOKEN));
    await shot(page, '9-mat-mang');
    state.mode = 'static'; state.view = view();
    await page.getByRole('button', { name: 'Thử lại' }).click();
    await page.waitForSelector('.pay');
    check('retry recovers using the token kept in memory', state.calls.length === 2 && state.calls[1].token === '<TOKEN>');
    await ctx.close();
  }

  // 6b. QR library fails to load -> text fallback with bank info
  {
    const { page, ctx } = await open('static', view(), '#' + TOKEN, { noQrLib: true });
    await page.waitForSelector('.qr-fallback');
    const t = await page.innerText('#app');
    check('QR library missing: fallback text and bank number, no broken image', /Không tạo được mã QR/.test(t) && /0123456789/.test(t) && (await page.locator('img.qr').count()) === 0);
    await shot(page, '10-khong-co-qr');
    await ctx.close();
  }

  // 7. copy buttons (clipboard permission granted)
  {
    const { page, ctx } = await open('static', view());
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await page.waitForSelector('img.qr[src^="data:image/png"]');
    await page.getByRole('button', { name: 'Sao chép số tài khoản' }).click();
    check('copy bank number', (await page.evaluate(() => navigator.clipboard.readText())) === '0123456789');
    await page.getByRole('button', { name: 'Sao chép số tiền' }).click();
    check('copy amount', (await page.evaluate(() => navigator.clipboard.readText())) === '615001');
    await page.getByRole('button', { name: 'Sao chép nội dung chuyển khoản' }).click();
    check('copy transfer note', (await page.evaluate(() => navigator.clipboard.readText())) === 'COC CD-001 HUONG TRA');
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${SHOTS}`);
process.exit(failed ? 1 : 0);
