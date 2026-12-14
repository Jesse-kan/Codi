// E2E for the OLD app (/index.html): its VietQR preview must render with the vendored same-origin
// don/vendor/qrcode.min.js (the old jsdelivr qrcode@1.5.3/build URL 404s). External hosts are aborted, so only
// the vendored library can provide QRCode. The drawn QR is decoded with jsQR and compared with the payload.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const jsQR = require('jsqr');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml' };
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

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('codi_app_settings_v1', JSON.stringify({ bankId: 'MB', bankNumber: '0123456789', bankOwner: 'NGUYEN VAN A' }));
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    return route.abort();
  });
  await page.goto(base + '/index.html');

  check(await page.evaluate(() => typeof QRCode !== 'undefined' && typeof QRCode.toDataURL === 'function'), 'QRCode.toDataURL is a function (same-origin vendored build)');

  await page.fill('#calc-order-code', 'CD-001');
  await page.fill('#calc-customer', 'Huong Tra');
  await page.fill('[data-field="unitPrice"][data-idx="0"]', '1000000');
  await page.waitForFunction(() => { const i = document.getElementById('live-qr-img'); return i && /^data:image\//.test(i.src) && !i.classList.contains('hidden'); }, null, { timeout: 8000 });
  check(true, '#live-qr-img shows a data:image src');

  const { dataUrl, depositText } = await page.evaluate(() => ({
    dataUrl: document.getElementById('live-qr-img').src,
    depositText: document.getElementById('sum-deposit').textContent,
  }));
  const deposit = depositText.replace(/\D/g, '');
  check(Number(deposit) > 0, `deposit shown: ${depositText}`);
  const px = await page.evaluate(async (u) => {
    const im = new Image(); im.src = u; await im.decode();
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height);
    return { w: c.width, h: c.height, data: Array.from(d.data) };
  }, dataUrl);
  const decoded = jsQR(Uint8ClampedArray.from(px.data), px.w, px.h);
  check(!!decoded, 'QR image decodes with jsQR');
  const got = decoded ? decoded.data : '';
  const crc16 = (str) => { let c = 0xFFFF; for (const ch of str) { c ^= ch.charCodeAt(0) << 8; for (let j = 0; j < 8; j++) { c = (c & 0x8000) ? ((c << 1) ^ 0x1021) : (c << 1); c &= 0xFFFF; } } return c.toString(16).toUpperCase().padStart(4, '0'); };
  check(/^000201/.test(got) && got.includes('A000000727') && got.includes('QRIBFTTA'), 'decoded payload is a VietQR (NAPAS) EMV string');
  check(got.includes('970422') && got.includes('0123456789'), 'payload carries the seeded bank BIN and account');
  check(got.includes('54' + String(deposit.length).padStart(2, '0') + deposit), 'payload carries the deposit amount shown on screen');
  check(got.slice(-4) === crc16(got.slice(0, -4)), 'payload CRC16 is valid');
  check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  await browser.close();
  server.close();
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('OK: old app QR renders and decodes');
