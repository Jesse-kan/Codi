// GĐ3 behavior of the real Studio staging page: the shop picker, switching shop, creating a shop.
// The page's own inline scripts run unchanged in a vm context against the real markup (linkedom). Only the outside
// world is faked: the Supabase client (RPCs), fetch (studio-api), localStorage, timers, dialogs and window.confirm.
// NOT covered here (needs a real browser): layout at 390px, real <dialog> behaviour, Tailwind classes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const html = readFileSync(new URL('../studio-staging/index.html', import.meta.url), 'utf8');

const A = 'f59a35e3-2280-4a29-91cd-1fbbf530f545'; // the shop CODI_CLOUD is configured for
const B = '22222222-0000-0000-0000-0000000000b2';
const C = '33333333-0000-0000-0000-0000000000c3';
const NEW = '44444444-0000-0000-0000-0000000000d4';
const HOSTILE = '"><img src=x onerror=alert(1)> \'q\'';

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const gate = () => { let open; const promise = new Promise((r) => { open = r; }); return { promise, open }; };

// shops: [{ workspace_id, shop_name, role }]. Options tune what the fakes answer.
async function boot({ shops, stored, listFails = false, confirmAnswer = true, readGate = {}, readFails = {}, saveGate = null, createError = null } = {}) {
  const { document } = parseHTML(html);
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = () => dialog.setAttribute('open', '');
    dialog.close = () => dialog.removeAttribute('open');
  }
  const store = new Map(stored ? [['codi_active_workspace', stored]] : []);
  const writes = [];
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { writes.push([k, v]); store.set(k, String(v)); },
    removeItem: (k) => store.delete(k),
  };
  const calls = { api: [], rpc: [], confirms: [] };
  const timers = [];
  let now = 0;
  const setTimeoutFake = (fn, ms = 0) => { const t = { fn, at: now + ms, live: true }; timers.push(t); return t; };
  const clearTimeoutFake = (t) => { if (t) t.live = false; };
  const advance = async (ms) => {
    now += ms;
    for (const t of timers) if (t.live && t.at <= now) { t.live = false; t.fn(); }
    await settle();
  };

  const list = shops.map((s) => ({ ...s }));
  const roleOf = (ws) => list.find((s) => s.workspace_id === ws)?.role ?? 'viewer';
  let revision = 7;
  const supabase = {
    createClient: () => ({
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { email: 'x@y.test' } } }, error: null }) },
      storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'u' }, error: null }) }) },
      rpc: async (name, args) => {
        calls.rpc.push({ name, args });
        if (name === 'my_studio_workspaces') {
          return listFails ? { data: null, error: { message: 'boom', code: 'XX000' } } : { data: list.map((s) => ({ ...s })), error: null };
        }
        if (name === 'create_my_shop') {
          if (createError) return { data: null, error: { message: createError, code: 'P0001' } };
          list.push({ workspace_id: NEW, shop_name: args.p_name, role: 'owner' });
          return { data: { workspace_id: NEW, shop_name: args.p_name }, error: null };
        }
        if (name === 'request_studio_access') {
          return list.some((s) => s.workspace_id === args.ws)
            ? { data: { status: 'member', role: roleOf(args.ws) }, error: null }
            : { data: { status: 'pending' }, error: null };
        }
        return { data: [], error: null };
      },
    }),
  };
  const fetchFake = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.api.push(body);
    const ws = body.workspace_id;
    if (body.action === 'read') {
      if (readGate[ws]) await readGate[ws].promise;
      if (readFails[ws]) return { ok: false, status: 500, json: async () => ({ message: 'đọc lỗi' }) };
      const name = list.find((s) => s.workspace_id === ws)?.shop_name || 'Shop';
      return { ok: true, status: 200, json: async () => ({
        revision: revision++, role: roleOf(ws), ai_provider: 'gemini', ai_ready: { gemini: true, claude: false },
        state: { settings: { shopName: name }, drafts: [], products: [] }, posts: [], inbox: [] }) };
    }
    if (body.action === 'save') {
      if (saveGate) await saveGate.promise;
      return { ok: true, status: 200, json: async () => ({ revision: revision++ }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const ctx = vm.createContext({
    document, localStorage, fetch: fetchFake, URL, console, crypto: { randomUUID: () => 'uuid' }, Promise,
    setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake, setInterval: () => 0, clearInterval: () => {},
    requestAnimationFrame: (cb) => cb(), location: { href: 'https://example.test/studio/' },
    lucide: { createIcons: () => {} }, tailwind: {}, scrollTo: () => {}, __supabase: supabase,
  });
  const listeners = {};
  ctx.window = ctx;
  ctx.addEventListener = (type, fn) => { (listeners[type] ||= []).push(fn); };
  ctx.confirm = (text) => { calls.confirms.push(text); return typeof confirmAnswer === 'function' ? confirmAnswer(text) : confirmAnswer; };

  const scripts = [...document.querySelectorAll('script')].filter((s) => !s.getAttribute('src')).map((s) => s.textContent);
  const cloudSrc = scripts.find((s) => s.includes('window.studioCloud ='));
  const cloudReplaced = cloudSrc.replace('import("https://esm.sh/@supabase/supabase-js@2.95.3")', 'Promise.resolve(globalThis.__supabase)');
  assert.notEqual(cloudReplaced, cloudSrc, 'the supabase import was not found to stub');
  for (const src of [scripts.find((s) => s.includes('window.CODI_CLOUD')), cloudReplaced, scripts.find((s) => s.includes('BOOTSTRAP'))]) {
    new vm.Script(src);
    vm.runInContext(src, ctx);
  }
  for (const fn of listeners.DOMContentLoaded || []) fn();
  await settle();

  assert.equal(document.getElementById('studio-login-status').textContent, '', 'the page boot hit an error');
  const text = (id) => document.getElementById(id).textContent;
  return {
    ctx, document, calls, writes, store, advance, text,
    active: () => vm.runInContext('window.studioCloud.activeWorkspace()', ctx),
    toasts: () => [...document.querySelectorAll('#toast-container > div')].map((t) => t.textContent),
    viewerMode: () => document.body.classList.contains('role-viewer'),
    membersHidden: () => document.getElementById('studio-members').classList.contains('hidden'),
    reads: () => calls.api.filter((c) => c.action === 'read').map((c) => c.workspace_id),
    saves: () => calls.api.filter((c) => c.action === 'save'),
    edit: () => ctx.window.saveSettingsForm({ preventDefault() {} }), // a real edit: calls saveState()
  };
}

const owner2 = [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }, { workspace_id: B, shop_name: 'Shop Hai', role: 'viewer' }];

// ---------------------------------------------------------------- the cloud client
test('before the list is loaded, and with an empty list, requests point at the configured shop', async () => {
  const p = await boot({ shops: [], stored: B });
  const ws = vm.runInContext('window.studioCloud.activeWorkspace()', p.ctx);
  assert.equal(ws, A, 'a person with no shop still targets the configured shop (join request flow)');
  await p.ctx.studioCloud.request('read');
  assert.equal(p.calls.api.at(-1).workspace_id, A);
});

test('after setActiveWorkspace every studio-api request and every RPC carries the new shop id', async () => {
  const p = await boot({ shops: owner2 });
  p.ctx.studioCloud.setActiveWorkspace(B);
  assert.equal(p.active(), B);
  await p.ctx.studioCloud.request('read');
  await p.ctx.studioCloud.request('save', { state: {}, revision: 1 });
  assert.deepEqual(p.calls.api.slice(-2).map((c) => c.workspace_id), [B, B]);
  await p.ctx.studioCloud.listMembers();
  await p.ctx.studioCloud.setMemberRole('u', 'viewer');
  await p.ctx.studioCloud.removeMember('u');
  await p.ctx.studioCloud.setAiProvider('gemini');
  await p.ctx.studioCloud.access();
  const rpcs = p.calls.rpc.slice(-5);
  assert.deepEqual(rpcs.map((c) => c.name), ['list_studio_members', 'set_studio_member_role', 'remove_studio_member', 'set_studio_ai_provider', 'request_studio_access']);
  assert.ok(rpcs.every((c) => c.args.ws === B), 'all RPCs target shop B');
  p.ctx.studioCloud.setActiveWorkspace(null);
  assert.equal(p.active(), A, 'null falls back to the configured shop');
});

test('the stored key is not written just because of the default (it is shared with the Orders page)', async () => {
  const p = await boot({ shops: owner2 });
  assert.equal(p.active(), A);
  assert.deepEqual(p.writes, []);
  const q = await boot({ shops: owner2, stored: B });
  assert.equal(q.active(), B, 'a stored shop the person still belongs to opens first');
  assert.deepEqual(q.writes, []);
});

// ---------------------------------------------------------------- boot
test('opening with shop B stored loads shop B with the role the person has THERE, not shop A', async () => {
  const p = await boot({ shops: owner2, stored: B });
  assert.deepEqual(p.reads(), [B]);
  assert.equal(p.viewerMode(), true, 'viewer of B gets read-only UI');
  assert.equal(p.membersHidden(), true, 'a viewer of B never sees the members panel');
  assert.match(p.text('studio-account-info'), /Chỉ xem/);
});

test('a person who belongs ONLY to shop B opens shop B and is not sent to join the configured shop A', async () => {
  const p = await boot({ shops: [{ workspace_id: B, shop_name: 'Shop Hai', role: 'editor' }] });
  assert.equal(p.active(), B);
  assert.deepEqual(p.reads(), [B]);
  const access = p.calls.rpc.filter((c) => c.name === 'request_studio_access');
  assert.deepEqual(access.map((c) => c.args.ws), [B], 'the access check goes to shop B');
  assert.match(p.text('studio-account-info'), /Biên tập/);
});

test('a person with no shop at all still sends the join request to the configured shop', async () => {
  const p = await boot({ shops: [] });
  const access = p.calls.rpc.filter((c) => c.name === 'request_studio_access');
  assert.deepEqual(access.map((c) => c.args.ws), [A]);
  assert.deepEqual(p.reads(), []);
});

// ---------------------------------------------------------------- switching
test('switching shop re-pulls the new shop, re-reads the role and refreshes the role UI and members panel', async () => {
  const p = await boot({ shops: owner2 });
  assert.equal(p.viewerMode(), false);
  assert.equal(p.membersHidden(), false, 'owner of A sees the members panel');
  assert.equal(await p.ctx.switchToShop(B), true);
  assert.equal(p.active(), B);
  assert.deepEqual(p.reads(), [A, B], 'a real read for shop B happened');
  assert.equal(p.viewerMode(), true, 'viewer of B: no owner controls left over from A');
  assert.equal(p.membersHidden(), true);
  assert.match(p.text('studio-account-info'), /Chỉ xem/);
  assert.equal(p.store.get('codi_active_workspace'), B, 'written because the person switched on purpose');

  const membersBefore = p.calls.rpc.filter((c) => c.name === 'list_studio_members').length;
  assert.equal(await p.ctx.switchToShop(A), true);
  await settle();
  assert.equal(p.viewerMode(), false);
  assert.equal(p.membersHidden(), false, 'back on A (owner): members panel returns');
  assert.match(p.text('studio-account-info'), /Quản trị/);
  const memberCalls = p.calls.rpc.filter((c) => c.name === 'list_studio_members');
  assert.ok(memberCalls.length > membersBefore, 'members of A reloaded');
  assert.equal(memberCalls.at(-1).args.ws, A);
  assert.ok(p.saves().length === 0, 'switching never saves');
});

test('switching to the shop that is already open does nothing', async () => {
  const p = await boot({ shops: owner2 });
  const before = p.calls.api.length;
  assert.equal(await p.ctx.switchToShop(A), false);
  assert.equal(p.calls.api.length, before);
});

test('an id that is not in the person\'s shop list is refused', async () => {
  const p = await boot({ shops: owner2 });
  assert.equal(await p.ctx.switchToShop(C), false);
  assert.equal(p.active(), A);
  assert.equal(p.reads().length, 1);
});

test('unsaved changes: declining the confirm means no switch, and the pending save still goes to the old shop', async () => {
  const p = await boot({ shops: owner2, confirmAnswer: false });
  p.edit();
  assert.equal(await p.ctx.switchToShop(B), false);
  assert.equal(p.calls.confirms.length, 1);
  assert.match(p.calls.confirms[0], /chưa đồng bộ/);
  assert.equal(p.active(), A);
  assert.equal(p.store.get('codi_active_workspace') ?? null, null);
  assert.deepEqual(p.reads(), [A]);
  await p.advance(500);
  assert.deepEqual(p.saves().map((c) => c.workspace_id), [A], 'the edit is still saved, to shop A');
});

test('unsaved changes: accepting clears the debounced save, so shop A data is never written into shop B', async () => {
  const p = await boot({ shops: owner2, confirmAnswer: true });
  p.edit();
  assert.equal(await p.ctx.switchToShop(B), true);
  assert.equal(p.calls.confirms.length, 1);
  await p.advance(2000);
  assert.deepEqual(p.saves(), [], 'no save at all: the pending timer was cleared');
  assert.equal(p.active(), B);
  assert.match(p.text('studio-sync-status'), /chỉ xem|Đã tải/i);
});

test('a save already in flight finishes against shop A before shop B becomes active', async () => {
  const saveGate = gate();
  const p = await boot({ shops: owner2, saveGate });
  p.edit();
  await p.advance(500); // the debounced save starts and waits on the network
  assert.equal(p.saves().length, 1);
  const switching = p.ctx.switchToShop(B);
  await settle();
  assert.equal(p.active(), A, 'not switched while a save is still being written');
  saveGate.open();
  assert.equal(await switching, true);
  assert.deepEqual(p.saves().map((c) => c.workspace_id), [A]);
  assert.equal(p.active(), B);
});

test('a second switch while a pull is running is refused and cannot interleave', async () => {
  const readGate = { [B]: gate() };
  const p = await boot({ shops: [...owner2, { workspace_id: C, shop_name: 'Shop Ba', role: 'editor' }], readGate });
  const first = p.ctx.switchToShop(B);
  await settle();
  assert.equal(await p.ctx.switchToShop(C), false, 'second switch refused while the first is loading');
  assert.ok(p.toasts().some((t) => /Đang tải/.test(t)));
  readGate[B].open();
  assert.equal(await first, true);
  assert.equal(p.active(), B);
  assert.deepEqual(p.reads(), [A, B], 'shop C was never read');
});

test('edits while a switch is loading are refused instead of being saved to the wrong shop', async () => {
  const readGate = { [B]: gate() };
  const p = await boot({ shops: owner2, readGate });
  const switching = p.ctx.switchToShop(B);
  await settle();
  p.edit();
  readGate[B].open();
  await switching;
  await p.advance(2000);
  assert.deepEqual(p.saves(), []);
});

test('if loading the new shop fails, the old shop stays active and nothing is stored', async () => {
  const p = await boot({ shops: owner2, readFails: { [B]: true } });
  assert.equal(await p.ctx.switchToShop(B), false);
  assert.equal(p.active(), A, 'still shop A');
  assert.equal(p.store.get('codi_active_workspace') ?? null, null);
  assert.equal(p.viewerMode(), false, 'role of A restored');
  assert.ok(p.toasts().some((t) => /đọc lỗi/.test(t)));
  await p.ctx.studioCloud.request('read');
  assert.equal(p.calls.api.at(-1).workspace_id, A);
});

// ---------------------------------------------------------------- reaching "create shop"
test('an owner with ONE shop sees the shop button and can reach "Tạo shop mới"', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }] });
  const button = p.document.getElementById('shop-switcher-btn');
  assert.equal(button.classList.contains('hidden'), false, 'the switcher is visible for an owner of one shop');
  p.ctx.openShopPicker();
  assert.equal(p.document.getElementById('shop-picker-dialog').hasAttribute('open'), true);
  assert.equal(p.document.getElementById('shop-picker-add-btn').classList.contains('hidden'), false);
  p.ctx.openCreateShopModal();
  assert.equal(p.document.getElementById('create-shop-dialog').hasAttribute('open'), true);
});

test('a person who only views or edits has no way to create a shop, and a viewer of one shop gets no button', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'viewer' }] });
  assert.equal(p.document.getElementById('shop-switcher-btn').classList.contains('hidden'), true);
  const q = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'editor' }, { workspace_id: B, shop_name: 'Shop Hai', role: 'viewer' }] });
  assert.equal(q.document.getElementById('shop-switcher-btn').classList.contains('hidden'), false, 'several shops: can switch');
  q.ctx.openShopPicker();
  assert.equal(q.document.getElementById('shop-picker-add-btn').classList.contains('hidden'), true, 'but not create');
});

test('creating a shop calls create_my_shop, switches to the new shop and reads it', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }] });
  p.ctx.openCreateShopModal();
  p.document.getElementById('new-shop-name').value = '   Shop   Mới  ';
  await p.ctx.submitCreateShop({ preventDefault() {} });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(p.calls.rpc.filter((c) => c.name === 'create_my_shop').map((c) => c.args))), [{ p_name: 'Shop Mới' }]);
  assert.equal(p.active(), NEW);
  assert.deepEqual(p.reads(), [A, NEW]);
  assert.equal(p.store.get('codi_active_workspace'), NEW);
  assert.equal(p.document.getElementById('create-shop-dialog').hasAttribute('open'), false);
  assert.ok(p.toasts().some((t) => /Shop Mới/.test(t)));
});

test('creating a shop while there are unsaved changes: declining keeps the old shop and says the new shop exists', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }], confirmAnswer: false });
  p.edit();
  p.document.getElementById('new-shop-name').value = 'Shop Mới';
  await p.ctx.submitCreateShop({ preventDefault() {} });
  await settle();
  assert.equal(p.active(), A);
  assert.ok(p.toasts().some((t) => /đã được tạo/.test(t) && /chưa chuyển/.test(t)), p.toasts().join(' | '));
});

test('create errors are shown in Vietnamese by code (SHOP_LIMIT, FORBIDDEN)', async () => {
  for (const [code, re] of [['SHOP_LIMIT', /giới hạn 10 shop/], ['FORBIDDEN', /Chỉ chủ shop|Quản trị/]]) {
    const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }], createError: code });
    p.document.getElementById('new-shop-name').value = 'Shop Mới';
    await p.ctx.submitCreateShop({ preventDefault() {} });
    await settle();
    assert.match(p.text('new-shop-status'), re, code);
    assert.equal(p.active(), A);
  }
});

test('an invalid name is rejected on the page before any RPC', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }] });
  p.document.getElementById('new-shop-name').value = '   ';
  await p.ctx.submitCreateShop({ preventDefault() {} });
  assert.equal(p.text('new-shop-status'), 'Nhập tên shop.');
  assert.equal(p.calls.rpc.filter((c) => c.name === 'create_my_shop').length, 0);
});

// ---------------------------------------------------------------- list failure
test('when the shop list cannot be loaded the person is told once and the configured shop keeps working', async () => {
  const p = await boot({ shops: owner2, stored: B, listFails: true });
  assert.equal(p.active(), A, 'configured shop');
  assert.deepEqual(p.reads(), [A]);
  const notices = p.toasts().filter((t) => /danh sách shop/i.test(t));
  assert.equal(notices.length, 1);
  await p.ctx.loadWorkspaces();
  assert.equal(p.toasts().filter((t) => /danh sách shop/i.test(t)).length, 1, 'not repeated');
  assert.equal(p.document.getElementById('shop-switcher-btn').classList.contains('hidden'), true);
});

// ---------------------------------------------------------------- hostile names
test('a hostile shop name stays inert text in the button, the picker and the toast', async () => {
  const shops = [{ workspace_id: A, shop_name: HOSTILE, role: 'owner' }, { workspace_id: B, shop_name: HOSTILE + ' 2', role: 'owner' }];
  const p = await boot({ shops });
  const button = p.document.getElementById('shop-switcher-btn');
  assert.equal(button.textContent.includes(HOSTILE), true, 'full name is in the button text (CSS truncates it, no 16-char slice)');
  assert.equal(button.querySelector('img'), null);
  p.ctx.openShopPicker();
  const list = p.document.getElementById('shop-picker-list');
  assert.equal(list.querySelector('img'), null, 'no element injected in the picker');
  assert.equal(list.querySelectorAll('button').length, 2);
  assert.ok(list.textContent.includes(HOSTILE));
  assert.equal(await p.ctx.switchToShop(B), true);
  const toast = p.document.getElementById('toast-container');
  assert.equal(toast.querySelector('img'), null, 'no element injected in the toast');
  assert.ok(p.toasts().some((t) => t.includes(HOSTILE + ' 2')));
  assert.equal(p.document.querySelector('header img'), null);
});

test('showToast writes the message with textContent', () => {
  const m = /function showToast\([\s\S]*?\n      }\n/.exec(html)[0];
  assert.doesNotMatch(m, /innerHTML/);
  assert.match(m, /textContent/);
});

// ---------------------------------------------------------------- markup rules
test('the shop button truncates with CSS and the dialog controls are at least 44px tall', () => {
  const { document } = parseHTML(html);
  const button = document.getElementById('shop-switcher-btn');
  assert.match(button.innerHTML + button.className, /truncate/);
  assert.match(html, /textContent = [^;]*shop_name[^;]*;/);
  assert.doesNotMatch(html, /shop_name\.slice\(/, 'no 16-character slice');
  const tall = (el) => /min-h-\[44px\]|\bh-11\b|\bh-12\b|\bpy-3\b/.test(el.className);
  for (const id of ['shop-picker-add-btn', 'new-shop-name', 'btn-create-shop-submit']) {
    assert.ok(tall(document.getElementById(id)), id + ' is at least 44px tall');
  }
  for (const dialog of ['shop-picker-dialog', 'create-shop-dialog']) {
    const close = document.getElementById(dialog).querySelector('button');
    assert.ok(/min-h-\[44px\]|\bh-11\b/.test(close.className) && /min-w-\[44px\]|\bw-11\b/.test(close.className), dialog + ' close button');
  }
  assert.match(html, /min-h-\[44px\]/);
});

test('every inline script of the page parses', () => {
  const { document } = parseHTML(html);
  const scripts = [...document.querySelectorAll('script')].filter((s) => !s.getAttribute('src'));
  assert.ok(scripts.length >= 3);
  for (const s of scripts) new vm.Script(s.textContent);
});
