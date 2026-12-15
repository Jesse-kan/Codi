// Tests for the old single-file app (index.html): runs the REAL functions cut out of the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function extractFn(name) {
  const m = new RegExp(`(?:async )?function ${name}\\(`).exec(html);
  assert.ok(m, `function ${name} not found in index.html`);
  let i = html.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < html.length; j++) {
    if (html[j] === '{') depth++;
    else if (html[j] === '}' && --depth === 0) return html.slice(m.index, j + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

function sandbox(extra = {}) {
  const store = {};
  const ctx = {
    orders: [], settings: { webhookUrl: 'https://example.test/exec', webhookType: 'gas' },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    crypto: globalThis.crypto, Uint8Array, Math, JSON, String, Error, Date,
    ...extra,
  };
  vm.createContext(ctx);
  vm.runInContext(['getDeviceTag', 'generateOrderCode', 'postToWebhook', 'checkBackupBanner'].map(extractFn).join('\n'), ctx);
  return ctx;
}

const reply = (body, init = {}) => async () => ({ ok: true, type: 'cors', status: 200, text: async () => body, ...init });

test('order code carries a stable per-device tag and continues the numbering', () => {
  const c = sandbox();
  const a = vm.runInContext('generateOrderCode()', c);
  assert.match(a, /^CD-[A-Z0-9]{2}-001$/);
  assert.equal(vm.runInContext('generateOrderCode()', c), a, 'same device, same tag');
  c.orders = [{ orderCode: 'CD-020' }, { orderCode: 'CD-Q3-021' }, { orderCode: 'tự đặt' }];
  assert.match(vm.runInContext('generateOrderCode()', c), /^CD-[A-Z0-9]{2}-022$/);
});

test('two devices get different tags (so their order codes do not collide)', () => {
  const tags = new Set();
  for (let i = 0; i < 30; i++) tags.add(vm.runInContext('getDeviceTag()', sandbox()));
  assert.ok(tags.size > 5);
});

test('Apps Script reply { ok:false } is a FAILURE, not a success', async () => {
  const c = sandbox({ fetch: reply(JSON.stringify({ ok: false, error: 'Exception: sheet locked' })) });
  await assert.rejects(() => vm.runInContext('postToWebhook({a:1})', c), /sheet locked/);
});

test('Apps Script HTML/login page (bad deployment) is a failure', async () => {
  const c = sandbox({ fetch: reply('<html>Sign in</html>') });
  await assert.rejects(() => vm.runInContext('postToWebhook({a:1})', c), /không trả kết quả hợp lệ/);
});

test('Apps Script { ok:true } and { status:"ok" } succeed', async () => {
  for (const body of [{ ok: true, updated: false }, { status: 'ok' }]) {
    const c = sandbox({ fetch: reply(JSON.stringify(body)) });
    assert.equal(await vm.runInContext('postToWebhook({a:1})', c), true);
  }
});

test('HTTP errors and opaque replies fail; n8n accepts any 2xx without error flag', async () => {
  await assert.rejects(() => vm.runInContext('postToWebhook({})', sandbox({ fetch: reply('', { ok: false, status: 500 }) })), /HTTP 500/);
  await assert.rejects(() => vm.runInContext('postToWebhook({})', sandbox({ fetch: reply('', { type: 'opaque' }) })), /chưa xác nhận/);
  const n8n = sandbox({ fetch: reply('Workflow was started') });
  n8n.settings.webhookType = 'n8n';
  assert.equal(await vm.runInContext('postToWebhook({})', n8n), true);
  const n8nErr = sandbox({ fetch: reply(JSON.stringify({ status: 'error', message: 'Sheet lỗi' })) });
  n8nErr.settings.webhookType = 'n8n';
  await assert.rejects(() => vm.runInContext('postToWebhook({})', n8nErr), /Sheet lỗi/);
});

test('backup banner shows only with orders and a backup older than 7 days', () => {
  const shown = (orders, lastBackupAt) => {
    const el = { classList: { toggle: (_c, hide) => { el.hidden = hide; } } };
    const c = sandbox({ document: { getElementById: () => el } });
    c.orders = orders; c.settings.lastBackupAt = lastBackupAt;
    vm.runInContext('checkBackupBanner()', c);
    return !el.hidden;
  };
  const day = 86400000;
  assert.equal(shown([], undefined), false, 'no orders, nothing to lose');
  assert.equal(shown([{}], undefined), true, 'never backed up');
  assert.equal(shown([{}], new Date(Date.now() - 8 * day).toISOString()), true);
  assert.equal(shown([{}], new Date(Date.now() - 2 * day).toISOString()), false);
});
