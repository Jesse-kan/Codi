import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { SheetError, isAppsScript, sendToSheet } from '../supabase/functions/_shared/studio_sheets.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const URL_OK = 'https://script.google.com/macros/s/abc/exec';
const row = { post_id: 'shop_1', tuyen_do: 'Dạo phố', caption: '=1+1', anh_url: '', kenh: 'IG, FB', gio_dang: '2026-12-30 20:00', trang_thai: 'Scheduled' };
const answer = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const send = (fetch, url = URL_OK) => sendToSheet(row, { url, token: 'secret-key', fetch });

// The real .gs file, run against an in-memory spreadsheet.
function gas({ locked = true, token = 'secret-key' } = {}) {
  const cells = []; const props = { SHEET_ID: 'x', ...(token ? { TOKEN: token } : {}) };
  let released = 0;
  const sheet = {
    getLastRow: () => cells.length, setFrozenRows() {},
    getRange: (r, c, h, w) => ({
      setValues: ([v]) => { assert.equal(v.length, w); cells[r - 1] = Array.from(v, (x) => String(x).replace(/^'/, '')); sheet.raw = v; },
      getValues: () => cells.slice(r - 1, r - 1 + h).map((x) => x.slice(c - 1, c - 1 + w)),
    }),
  };
  let tab = null;
  const ss = { getId: () => 'x', getSheetByName: () => tab, insertSheet: () => (tab = sheet) };
  const ctx = vm.createContext({
    console: { log() {}, error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => locked, releaseLock: () => { released++; } }) },
    SpreadsheetApp: { openById: () => ss, getActiveSpreadsheet: () => ss, flush() {} },
    Utilities: { formatDate: () => '2026-12-23 21:00', getUuid: () => 'uuid' },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => t }) },
  });
  vm.runInContext(read('google-apps-script/studio-lich-dang.gs'), ctx);
  return { cells, props, sheet, ctx, released: () => released,
    fetch: async (_url, init) => new Response(ctx.doPost({ postData: { contents: init.body } })) };
}

test('a post travels from the function into the sheet, and a second send updates the same row', async () => {
  const g = gas();
  await send(g.fetch);
  await sendToSheet({ ...row, trang_thai: 'Published' }, { url: URL_OK, token: 'secret-key', fetch: g.fetch });
  await sendToSheet({ ...row, post_id: 'shop_2' }, { url: URL_OK, token: 'secret-key', fetch: g.fetch });
  assert.equal(g.cells.length, 3, 'header + two posts');
  assert.deepEqual(g.cells[1].slice(0, 7), ['shop_1', 'Dạo phố', '=1+1', '', 'IG, FB', '2026-12-30 20:00', 'Đã đăng']);
  assert.equal(g.sheet.raw[2], "'=1+1", 'a caption is never written as a formula');
  assert.equal(g.released(), 3);
});

test('the wrong key, or a script that was never set up, writes nothing', async () => {
  for (const token of ['other', '']) {
    const g = gas({ token });
    await assert.rejects(send(g.fetch), (e) => e instanceof SheetError && /Mã bí mật/.test(e.message));
    assert.equal(g.cells.length, 0);
  }
});

test('a busy sheet asks for a retry and does not release a lock it never held', async () => {
  const g = gas({ locked: false });
  await assert.rejects(send(g.fetch), /đang bận/);
  assert.equal(g.released(), 0);
});

test('caiDat makes the key once and keeps it on a second run', () => {
  const g = gas({ token: '' });
  g.ctx.caiDat(); const first = g.props.TOKEN; g.props.TOKEN = first + 'x'; g.ctx.caiDat();
  assert.ok(first); assert.equal(g.props.TOKEN, first + 'x');
});

test('the key is never sent to an address that is not the Apps Script web app', async () => {
  for (const url of ['', 'https://x.app.n8n.cloud/webhook/a', 'http://script.google.com/macros/s/a/exec',
    'https://script.google.com.evil.vn/macros/s/a/exec', 'https://script.google.com/macros/s/a/dev']) {
    assert.equal(isAppsScript(url), false, url);
    let called = false;
    await assert.rejects(send(async () => { called = true; }, url), SheetError);
    assert.equal(called, false);
  }
});

test('each failure names its cause without leaking the address or the key', async () => {
  const cases = [
    [answer('<html>login</html>'), /quyền truy cập/], [answer('no', 500), /500/], [answer({ status: 'error', code: 'failed' }), /chưa xác nhận/],
    [answer('null'), /chưa xác nhận/], [async () => { throw new Error('boom ' + URL_OK); }, /không trả lời kịp/],
  ];
  for (const [f, want] of cases) {
    await assert.rejects(send(f), (e) => e instanceof SheetError && want.test(e.message) && !/secret-key|macros/.test(e.message));
  }
});

test('drain sends due reminders before touching Sheets', () => {
  assert.ok(read('supabase/functions/studio-api/index.ts').includes('? ["telegram", "sheet"] : ["sheet"])'));
});

test('every change to a post is written to Sheets right away, only for the bridge shop, and never sends a reminder', () => {
  const api = read('supabase/functions/studio-api/index.ts');
  assert.match(api, /synced\) EdgeRuntime\.waitUntil\(drain\(\["sheet"\]\)\.catch/);
  const handler = api.slice(api.indexOf('body.action === "approve_post"'));
  assert.equal(handler.split('syncSoon(workspace);').length - 1, 2);
  assert.ok(handler.indexOf('syncSoon(workspace);') > handler.indexOf('.upsert('));
  assert.ok(handler.lastIndexOf('syncSoon(workspace);') > handler.indexOf('need(updated,'));
});
