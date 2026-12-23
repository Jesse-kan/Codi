// GĐ3 behavior of the real Studio staging page: the shop picker, switching shop, creating a shop.
// The page's own inline scripts run unchanged in a vm context against the real markup (linkedom). Only the outside
// world is faked: the Supabase client (RPCs), fetch (studio-api), localStorage, timers, dialogs and window.confirm.
// NOT covered here (needs a real browser): layout at 390px, real <dialog> behaviour, Tailwind classes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as social from '../studio-staging/social-ui.mjs';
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
// staff: { [ws]: { members: [...], queue: [...] } } answers list_studio_members / list_studio_access for that shop.
// membersGate / membersFail: { [ws]: gate | true } hold or fail list_studio_members (fill them after boot to affect later loads).
// apiGate / apiReply: { [action]: gate | reply } hold or answer a studio-api action (approve_post, generate_plan, ...).
// readExtra: { [ws]: { state, posts } } what `read` returns for that shop. listError: the error object my_studio_workspaces gives.
async function boot({ shops, stored, listFails = false, listError = null, confirmAnswer = true, readGate = {}, readFails = {}, saveGate = null, createError = null,
  staff = {}, membersGate = {}, membersFail = {}, apiGate = {}, apiReply = {}, readExtra = {}, pricing = {}, hash = "", allowBootError = false } = {}) {
  const { document, window: dom } = parseHTML(html);
  // Linkedom supplies only a getter for HTMLSelectElement.value.
  Object.defineProperty(document.getElementById('social-channel'), 'value', {value:'FB',writable:true});
  Object.defineProperty(document.getElementById('set-industry'), 'value', {value:'',writable:true});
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

  let failList = listFails;
  const intervals = [];
  const list = shops.map((s) => ({ ...s }));
  const roleOf = (ws) => list.find((s) => s.workspace_id === ws)?.role ?? 'viewer';
  let revision = 7;
  const supabase = {
    createClient: () => ({
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { email: 'x@y.test' } } }, error: null }),
        signInWithPassword: async () => ({ error: null }) },
      storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'u' }, error: null }) }) },
      rpc: async (name, args) => {
        calls.rpc.push({ name, args });
        if (name === 'studio_pricing') return { data: pricing[args.p_workspace] || null, error: null };
        if (name === 'my_studio_workspaces') {
          if (listError) return { data: null, error: listError };
          return failList ? { data: null, error: { message: 'boom', code: 'XX000' } } : { data: list.map((s) => ({ ...s })), error: null };
        }
        if (name === 'list_studio_members') {
          if (membersGate[args.ws]) await membersGate[args.ws].promise;
          if (membersFail[args.ws]) return { data: null, error: { message: 'members boom', code: 'XX000' } };
          return { data: (staff[args.ws]?.members || []).map((m) => ({ ...m })), error: null };
        }
        if (name === 'list_studio_access') return { data: (staff[args.ws]?.queue || []).map((m) => ({ ...m })), error: null };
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
      const extra = readExtra[ws] || {};
      return { ok: true, status: 200, json: async () => ({
        revision: revision++, social_ready: true, auto_accounts: extra.auto || [], role: roleOf(ws), ai_provider: 'gemini', ai_ready: { gemini: true, claude: false },
        state: extra.state === null ? null : { settings: { shopName: name }, drafts: [], products: [], ...(extra.state || {}) }, posts: extra.posts || [], inbox: [] }) };
    }
    if (body.action === 'save') {
      if (saveGate) await saveGate.promise;
      return { ok: true, status: 200, json: async () => ({ revision: revision++ }) };
    }
    if (apiGate[body.action]) await apiGate[body.action].promise;
    const reply = apiReply[body.action] || {};
    return { ok: true, status: 200, json: async () => reply };
  };

  const ctx = vm.createContext({
    social, document, localStorage, fetch: fetchFake, URL, console, crypto: { randomUUID: () => 'uuid' }, Promise,
    setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake, setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval: () => {},
    requestAnimationFrame: (cb) => cb(), location: { hash, href: 'https://example.test/studio/' },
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

  if (!allowBootError) assert.equal(document.getElementById('studio-login-status').textContent, '', 'the page boot hit an error');
  const text = (id) => document.getElementById(id).textContent;
  return {
    ctx, document, calls, writes, store, advance, text, list,
    tick: () => intervals.forEach((fn) => fn()), // the 30 s refresh timer
    failList: (v) => { failList = v; },
    submit: (id) => document.getElementById(id).dispatchEvent(new dom.Event('submit', { cancelable: true })),
    apiOf: (action) => calls.api.filter((c) => c.action === action),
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

test('no invitation means no automatic join request', async () => {
  const p = await boot({ shops: [] });
  const access = p.calls.rpc.filter((c) => c.name === 'request_studio_access');
  assert.deepEqual(access, []);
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
  // B is an EDITOR, so the role check does not refuse the edit: only the "switching" guard in saveState can.
  const readGate = { [B]: gate() };
  const p = await boot({ shops: [owner2[0], { ...owner2[1], role: 'editor' }], readGate });
  const switching = p.ctx.switchToShop(B);
  await settle();
  p.edit();
  assert.ok(p.toasts().some((t) => /Đang chuyển shop/.test(t)), 'the person is told why the edit was not kept');
  readGate[B].open();
  await switching;
  await p.advance(2000);
  assert.deepEqual(p.saves(), []);
});

test('the 30 s refresh timer cannot start a pull of the old shop while a switch waits for a running save', async () => {
  const saveGate = gate();
  const p = await boot({ shops: [owner2[0], { ...owner2[1], role: 'editor' }], saveGate });
  p.ctx.switchTab('drafts'); // the refresh timer only pulls on the Lịch / Nháp tabs
  p.edit();
  await p.advance(500); // a save is running (held)
  const switching = p.ctx.switchToShop(B); // accepts the confirm, now waits for that save
  await settle();
  const readsBefore = p.reads().length;
  p.tick();
  await settle();
  assert.equal(p.reads().length, readsBefore, 'no read started during the switch');
  saveGate.open();
  assert.equal(await switching, true);
  assert.deepEqual(p.reads(), [A, B]);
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
test('when the shop list FAILS to load the person is stopped with a clear message and NO join request is sent', async () => {
  const p = await boot({ shops: owner2, stored: B, listFails: true, allowBootError: true });
  assert.deepEqual(p.calls.rpc.filter((c) => c.name === 'request_studio_access'), [], 'no join request for the configured shop');
  assert.deepEqual(p.reads(), [], 'nothing was opened');
  assert.match(p.text('studio-login-status'), /danh sách shop/i);
  assert.equal(p.document.getElementById('studio-login').hasAttribute('open'), true, 'the login/retry dialog is open');
  assert.equal(p.document.getElementById('studio-pending').hasAttribute('open'), false, 'not shown as "waiting for the owner"');
  assert.equal(p.toasts().filter((t) => /danh sách shop/i.test(t)).length, 1);
});

test('after a failed list, trying again with the network back enters the right shop and still sends no join request to shop A', async () => {
  const p = await boot({ shops: [{ workspace_id: B, shop_name: 'Shop Hai', role: 'editor' }], listFails: true, allowBootError: true });
  p.failList(false);
  p.submit('studio-login-form');
  await settle();
  assert.equal(p.active(), B);
  assert.deepEqual(p.calls.rpc.filter((c) => c.name === 'request_studio_access').map((c) => c.args.ws), [B]);
  assert.deepEqual(p.reads(), [B]);
  assert.equal(p.text('studio-login-status'), '');
});

test('a server that does not have my_studio_workspaces yet keeps working on the configured shop (old behaviour)', async () => {
  const listError = { message: 'Could not find the function public.my_studio_workspaces', code: 'PGRST202' };
  const p = await boot({ shops: owner2, listError });
  assert.equal(p.active(), A);
  assert.deepEqual(p.calls.rpc.filter((c) => c.name === 'request_studio_access').map((c) => c.args.ws), [A]);
  assert.deepEqual(p.reads(), [A]);
  assert.equal(p.toasts().filter((t) => /nhiều shop/i.test(t)).length, 1);
  assert.equal(p.document.getElementById('shop-switcher-btn').classList.contains('hidden'), true);
});

test('an EMPTY list (loaded fine) does not send a join request; if shops show up later the next load picks one', async () => {
  const p = await boot({ shops: [] });
  assert.deepEqual(p.calls.rpc.filter((c) => c.name === 'request_studio_access').map((c) => c.args.ws), []);
  assert.equal(p.document.getElementById('studio-pending').hasAttribute('open'), true);
  p.list.push({ workspace_id: B, shop_name: 'Shop Hai', role: 'editor' }); // the owner of shop B added the person
  await p.ctx.recheckStudioAccess();
  await settle();
  assert.equal(p.active(), B, 'an empty first load must not freeze the choice on the configured shop');
  assert.deepEqual(p.reads(), [B]);
  assert.equal(p.document.getElementById('studio-pending').hasAttribute('open'), false);
});

test('a later refresh failure keeps the open shop and says so once', async () => {
  const p = await boot({ shops: owner2 });
  p.failList(true);
  await p.ctx.loadWorkspaces();
  await p.ctx.loadWorkspaces();
  assert.equal(p.active(), A);
  assert.equal(p.toasts().filter((t) => /danh sách shop/i.test(t)).length, 1, 'not repeated');
});

// ---------------------------------------------------------------- members panel across a switch
const staffA = { members: [{ user_id: 'u-a1', email: 'nhanvien-a@x.test', role: 'editor' }], queue: [{ user_id: 'u-a2', email: 'cho-duyet-a@x.test' }] };
const owners = [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }, { workspace_id: B, shop_name: 'Shop Hai', role: 'owner' }];

test('owner of A to owner of B: shop A staff rows and their buttons are gone at once, even if B\'s members are slow or fail', async () => {
  for (const mode of ['pending', 'fails']) {
    const membersGate = {}; const membersFail = {};
    const p = await boot({ shops: owners, staff: { [A]: staffA }, membersGate, membersFail });
    assert.match(p.document.getElementById('studio-member-list').textContent, /nhanvien-a@x\.test/, 'A staff shown first');
    assert.match(p.document.getElementById('studio-member-list').innerHTML, /Xóa/);
    if (mode === 'pending') membersGate[B] = gate(); else membersFail[B] = true;
    assert.equal(await p.ctx.switchToShop(B), true);
    await settle();
    for (const id of ['studio-member-list', 'studio-pending-list']) {
      const el = p.document.getElementById(id);
      assert.doesNotMatch(el.innerHTML, /nhanvien-a|cho-duyet-a|Xóa|Đổi quyền|Duyệt/, mode + ': ' + id + ' still has shop A rows');
    }
  }
});

test('a members answer for shop A that arrives after the switch is not drawn into shop B', async () => {
  const membersGate = {};
  const p = await boot({ shops: [owners[0], { ...owners[1], role: 'viewer' }], staff: { [A]: staffA }, membersGate });
  membersGate[A] = gate();
  const loading = p.ctx.loadStudioMembers(); // asks shop A, answer is held
  await settle();
  assert.equal(await p.ctx.switchToShop(B), true);
  membersGate[A].open();
  await loading;
  await settle();
  assert.equal(p.document.getElementById('studio-member-list').innerHTML.trim(), '', 'late answer for A was dropped');
  assert.equal(p.document.getElementById('studio-pending-list').innerHTML.trim(), '');
});

test('B\'s own members replace A\'s, and A\'s late answer then cannot overwrite them', async () => {
  const membersGate = {};
  const p = await boot({ shops: owners, staff: { [A]: staffA, [B]: { members: [{ user_id: 'u-b1', email: 'nhanvien-b@x.test', role: 'viewer' }], queue: [] } }, membersGate });
  membersGate[A] = gate();
  const loading = p.ctx.loadStudioMembers();
  await settle();
  assert.equal(await p.ctx.switchToShop(B), true);
  await settle();
  assert.match(p.document.getElementById('studio-member-list').textContent, /nhanvien-b@x\.test/);
  membersGate[A].open();
  await loading;
  await settle();
  assert.doesNotMatch(p.document.getElementById('studio-member-list').textContent, /nhanvien-a@x\.test/);
  assert.match(p.document.getElementById('studio-member-list').textContent, /nhanvien-b@x\.test/);
});

// ---------------------------------------------------------------- actions in flight across a switch
const draftA = { id: 'd_1', line: 'Tuyến Đi Làm', dayIndex: 0, time: '20:00', scheduledTime: '2099-01-01 20:00', channels: ['IG'], productIds: [], toneIndex: 0, caption: 'Xin chào' };
const productA = { id: 'p_1', name: 'Áo Oxford', line: 'Tuyến Đi Làm', importVnd: 1000, sellVnd: 2000, image: '' };
const postA = { id: 'post_1', scheduled_at: '2099-01-01T13:00:00Z', status: 'Scheduled', product_ids: [], sheet_dirty: false, channels: ['IG'], caption: 'c', line: 'L', revision: 3 };
const ownerEditor = [{ workspace_id: A, shop_name: 'Shop Một', role: 'owner' }, { workspace_id: B, shop_name: 'Shop Hai', role: 'editor' }];
const OK_APPROVE = { status: 'ok', message: 'Đã lưu lịch. Đang chờ đồng bộ Google Sheets.', synced: true };

test('approve_post started in A and answered after the switch to B: sent with A, nothing applied or saved in B', async () => {
  const apiGate = { approve_post: gate() };
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { drafts: [draftA] } } }, apiGate, apiReply: { approve_post: OK_APPROVE } });
  const approving = p.ctx.approveDraft('d_1');
  await settle();
  assert.deepEqual(p.apiOf('approve_post').map((c) => c.workspace_id), [A]);
  assert.equal(await p.ctx.switchToShop(B), true);
  const readsBefore = p.reads().length;
  apiGate.approve_post.open();
  await approving;
  await p.advance(2000);
  assert.deepEqual(p.saves(), [], 'no save for shop B');
  assert.equal(p.reads().length, readsBefore, 'no pull of B caused by the old action');
  assert.ok(p.toasts().some((t) => /shop trước/.test(t)), 'the person is told it happened in the previous shop: ' + p.toasts().join(' | '));
  assert.equal(p.toasts().some((t) => /Đã lưu lịch\. Kiểm tra/.test(t)), false, 'no success toast pretending it is B');
});

test('an action that was started in A is sent with A even if the switch resumes while it waits for its own save', async () => {
  const saveGate = gate();
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { drafts: [draftA] } } }, saveGate, apiReply: { approve_post: OK_APPROVE } });
  p.edit(); // unsaved change in A
  const approving = p.ctx.approveDraft('d_1'); // flushes that save first, and the save is held
  await settle();
  assert.equal(p.saves().length, 1);
  const switching = p.ctx.switchToShop(B); // confirm accepted, now waits for the same save
  await settle();
  saveGate.open();
  await Promise.all([approving, switching]);
  await p.advance(2000);
  assert.deepEqual(p.apiOf('approve_post').map((c) => c.workspace_id), [A], 'never sent with B\'s id');
  assert.deepEqual(p.saves().map((c) => c.workspace_id), [A]);
});

test('approving is refused while a switch is loading', async () => {
  const readGate = { [B]: gate() };
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { drafts: [draftA] } } }, readGate, apiReply: { approve_post: OK_APPROVE } });
  const switching = p.ctx.switchToShop(B);
  await settle();
  await p.ctx.approveDraft('d_1');
  assert.deepEqual(p.apiOf('approve_post'), []);
  assert.ok(p.toasts().some((t) => /Đang chuyển shop/.test(t)));
  readGate[B].open();
  await switching;
});

test('generate_plan answered after the switch: the drafts are not added to shop B and nothing is saved', async () => {
  const apiGate = { generate_plan: gate() };
  const reply = { status: 'ok', provider: 'gemini', posts: [{ caption: 'Bài mới', channels: ['IG'] }] };
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { products: [productA] } } }, apiGate, apiReply: { generate_plan: reply } });
  const generating = p.ctx.runAiWeeklyGenerator();
  await settle();
  assert.deepEqual(p.apiOf('generate_plan').map((c) => c.workspace_id), [A]);
  assert.equal(await p.ctx.switchToShop(B), true);
  apiGate.generate_plan.open();
  await generating;
  await p.advance(2000);
  assert.deepEqual(p.saves(), [], 'the plan for A was not saved into B');
  assert.ok(p.toasts().some((t) => /shop trước/.test(t)), p.toasts().join(' | '));
  assert.equal(p.document.getElementById('modal-ai-loading').classList.contains('hidden'), true, 'the progress dialog is closed');
});

test('mark_published answered after the switch does not pull shop B', async () => {
  const apiGate = { mark_published: gate() };
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { posts: [postA] } }, apiGate });
  const marking = p.ctx.markPostPublished('post_1');
  await settle();
  assert.deepEqual(p.apiOf('mark_published').map((c) => c.workspace_id), [A]);
  assert.equal(await p.ctx.switchToShop(B), true);
  const readsBefore = p.reads().length;
  apiGate.mark_published.open();
  await marking;
  await settle();
  assert.equal(p.reads().length, readsBefore);
  assert.ok(p.toasts().some((t) => /shop trước/.test(t)), p.toasts().join(' | '));
});

test('edit_post answered after the switch does not pull shop B', async () => {
  const apiGate = { edit_post: gate() };
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { posts: [postA] } }, apiGate });
  p.ctx.openEditTimeModal('post_1');
  p.document.getElementById('edit-post-datetime').value = '2099-01-02T20:00';
  const saving = p.ctx.saveEditedPostTime();
  await settle();
  assert.deepEqual(p.apiOf('edit_post').map((c) => c.workspace_id), [A]);
  assert.equal(await p.ctx.switchToShop(B), true);
  const readsBefore = p.reads().length;
  apiGate.edit_post.open();
  await saving;
  await settle();
  assert.equal(p.reads().length, readsBefore);
  assert.ok(p.toasts().some((t) => /shop trước/.test(t)), p.toasts().join(' | '));
});

const futurePosts = (status, extra = {}) => ({ [A]: { posts: [{ ...postA, status, ...extra }] } });
async function openPost(p) { await p.ctx.openEditTimeModal('post_1'); return p.document; }

test('editing only the text of an approved post keeps its time, even after the reminder time has passed', async () => {
  const p = await boot({ shops: ownerEditor, readExtra: futurePosts('Sent', { scheduled_at: '2020-01-01T13:00:00Z' }) });
  const doc = await openPost(p);
  assert.equal(doc.getElementById('edit-post-caption').value, 'c');
  doc.getElementById('edit-post-caption').value = '  Giá mới 250k  ';
  await p.ctx.saveEditedPostTime();
  const [call] = p.apiOf('edit_post');
  assert.equal(call.caption, 'Giá mới 250k');
  assert.equal(call.revision, 3);
  assert.equal('scheduled_time' in call, false, 'an unchanged past time is not sent');
});

test('editing sends a changed time, and refuses an empty text or a past time', async () => {
  const p = await boot({ shops: ownerEditor, readExtra: futurePosts('Scheduled') });
  const doc = await openPost(p);
  doc.getElementById('edit-post-caption').value = '   ';
  await p.ctx.saveEditedPostTime();
  doc.getElementById('edit-post-caption').value = 'c';
  doc.getElementById('edit-post-datetime').value = '2020-01-02T20:00';
  await p.ctx.saveEditedPostTime();
  assert.equal(p.apiOf('edit_post').length, 0);
  doc.getElementById('edit-post-datetime').value = '2099-01-02T20:00';
  await p.ctx.saveEditedPostTime();
  assert.equal(p.apiOf('edit_post')[0].scheduled_time, '2099-01-02 20:00');
});

test('cancel sends cancel_post once, and a cancelled post only offers a new schedule', async () => {
  const p = await boot({ shops: ownerEditor, readExtra: futurePosts('Scheduled') });
  await p.ctx.cancelScheduledPost('post_1');
  assert.deepEqual(p.apiOf('cancel_post').map((c) => [c.workspace_id, c.post_id, c.revision]), [[A, 'post_1', 3]]);

  const q = await boot({ shops: ownerEditor, readExtra: futurePosts('Cancelled') });
  await q.ctx.cancelScheduledPost('post_1');
  assert.equal(q.apiOf('cancel_post').length, 0);
  q.ctx.setScheduleStatusFilter('Tất cả');
  const html = q.document.getElementById('schedule-list').innerHTML;
  assert.match(html, /Đã hủy/); assert.match(html, /Đặt lại lịch/);
  assert.doesNotMatch(html, /Hủy bài|Xác nhận đã đăng/);
  await openPost(q);
  await q.ctx.saveEditedPostTime();
  assert.equal(q.apiOf('edit_post')[0].scheduled_time, '2099-01-01 20:00', 'a restored post always sends its time');
});

test('a viewer sees no edit or cancel button', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop Một', role: 'viewer' }], readExtra: futurePosts('Scheduled') });
  p.ctx.setScheduleStatusFilter('Tất cả');
  assert.doesNotMatch(p.document.getElementById('schedule-list').innerHTML, /Sửa bài|Hủy bài/);
});

test('a plain request reads the shop id when it is CALLED, not after the session lookup', async () => {
  const p = await boot({ shops: owner2 });
  const sending = p.ctx.studioCloud.request('read'); // session lookup is still pending here
  p.ctx.studioCloud.setActiveWorkspace(B);
  await sending;
  assert.equal(p.calls.api.at(-1).workspace_id, A);
});

// ---------------------------------------------------------------- sync message
test('approve on a shop without Sheets shows the server message instead of "check the sync status"', async () => {
  const message = 'Đã lưu lịch. Shop này chưa nối Google Sheets và Telegram, nên bài không tự đồng bộ hay nhắn Telegram.';
  const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { drafts: [draftA] } } }, apiReply: { approve_post: { status: 'ok', message, synced: false } } });
  await p.ctx.approveDraft('d_1');
  await settle();
  assert.ok(p.toasts().includes(message), p.toasts().join(' | '));
  assert.equal(p.toasts().some((t) => /Kiểm tra trạng thái đồng bộ/.test(t)), false);
});

test('approve with synced true, or an old server that sends no synced field, keeps the usual toast', async () => {
  for (const reply of [OK_APPROVE, { status: 'ok', message: 'Đã lưu lịch.' }]) {
    const p = await boot({ shops: ownerEditor, readExtra: { [A]: { state: { drafts: [draftA] } } }, apiReply: { approve_post: reply } });
    await p.ctx.approveDraft('d_1');
    await settle();
    assert.ok(p.toasts().some((t) => /Đã lưu lịch\. Kiểm tra trạng thái đồng bộ/.test(t)), JSON.stringify(reply) + ' -> ' + p.toasts().join(' | '));
  }
});

// ---------------------------------------------------------------- rename
test('common settings supply the name and CNY quote for this shop only', async () => {
  const p = await boot({ shops: owners, hash:'#/content', pricing:{[A]:{name:'Tiệm Mới Tên',rate:3950}} });
  assert.equal(p.text('shop-switcher-name'), 'Tiệm Mới Tên');
  assert.equal(p.document.getElementById('set-shop-name').readOnly,true);
  assert.equal(+p.document.getElementById('set-rate').value,3950);
  assert.equal(p.document.getElementById('settings-form').hasAttribute('data-skip'),false);
  assert.equal(p.document.getElementById('line-manager').hasAttribute('data-skip'),true);
  p.ctx.openShopPicker();
  const rows = [...p.document.querySelectorAll('#shop-picker-list button')].map(b => b.textContent);
  assert.ok(rows.some(r => r.includes('Tiệm Mới Tên')));
  assert.ok(rows.some(r => r.includes('Shop Hai')));
  await p.ctx.switchToShop(B);
  assert.equal(p.document.getElementById('set-rate').value,'');
});

test('a missing shared quote never silently falls back to old CNY pricing', async () => {
  const p = await boot({shops: owners, hash:'#/kho-do'});
  const cur=p.document.getElementById('prod-currency');
  Object.defineProperty(cur,'value',{value:'CNY',writable:true});
  p.document.getElementById('prod-import-price').value='100';
  p.ctx.updateSuggestedSellPrice();
  assert.match(p.text('suggested-sell-price'),/Chưa có tỷ giá CNY/);
  await p.ctx.handleAddProduct({preventDefault(){}});
  assert.equal(p.saves().length,0);
  cur.value='VND';
  p.ctx.updateSuggestedSellPrice();
  assert.doesNotMatch(p.text('suggested-sell-price'),/Chưa có/);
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

test('narrow header (class level, not seen in a browser): the shop button is capped and the status pill drops its text below sm', () => {
  const { document } = parseHTML(html);
  const button = document.getElementById('shop-switcher-btn');
  assert.match(button.className, /max-w-\[7rem\]/);
  assert.match(button.className, /min-h-\[44px\]/);
  const text = document.getElementById('header-n8n-text');
  assert.match(text.className, /\bhidden\b/);
  assert.match(text.className, /\bsm:inline\b/);
  const pill = document.getElementById('header-n8n-status');
  assert.ok(pill.getAttribute('aria-label'), 'an icon-only pill still has a name');
});

test('every inline script of the page parses', () => {
  const { document } = parseHTML(html);
  const scripts = [...document.querySelectorAll('script')].filter((s) => !s.getAttribute('src'));
  assert.ok(scripts.length >= 3);
  for (const s of scripts) new vm.Script(s.textContent);
});

test('empty shop import pins target and keeps common name and rate, including missing rate', async () => {
  for (const rate of [3950, null]) {
    const p = await boot({ shops:owners, readExtra:{[A]:{state:null}}, pricing:{[A]:{name:'Tên chung',rate}} });
    p.store.set('codi_studio_staging_v2', JSON.stringify({
      settings:{shopName:'Tên cũ', rate:3700},products:[{id:'one',name:'Áo'}],drafts:[]
    }));
    const pending=p.ctx.migrateStudioData();
    assert.equal(await p.ctx.switchToShop(B),false);
    await pending;
    assert.equal(p.saves().length,1);
    assert.equal(p.saves()[0].workspace_id,A);
    assert.equal(p.saves()[0].state.settings.shopName,'Tên chung');
    assert.equal(p.saves()[0].state.settings.rate,rate??undefined);
  }
});

test('turning on a channel only controls suggestions and never claims a Meta login', async () => {
  const p = await boot({shops:ownerEditor,hash:'#/content'});
  p.document.getElementById('toggle-fb').checked=true;
  p.ctx.updateChannelStatusLabels();
  assert.doesNotMatch(p.text('status-txt-fb'),/đã kết nối/i);
});

test('select two accounts explicitly, keep both on approval and clear the list when switching shops', async () => {
  const links = ['mai','hoa'].map(name=>({channel:'IG',name,url:'https://www.instagram.com/'+name}));
  const p = await boot({shops:ownerEditor, hash:'#/bai-viet', readExtra:{[A]:{state:{
    settings:{socialLinks:links}, drafts:[structuredClone(draftA)]
  }}},apiReply:{approve_post:OK_APPROVE}});
  assert.equal(p.document.querySelectorAll('[data-target-url]').length,2);
  await p.ctx.approveDraft('d_1');
  assert.equal(p.apiOf('approve_post').length,0);
  for (const link of links) p.ctx.selectDestination('d_1',link.url,true);
  await p.ctx.approveDraft('d_1');
  assert.deepEqual(p.apiOf('approve_post')[0].target_urls,links.map(l=>l.url));
  await p.ctx.switchToShop(B);
  assert.equal(p.document.querySelectorAll('[data-target-url]').length,0);
});

test('switching shops asks before dropping a half-entered profile and never carries it over', async () => {
  let allow = false;
  const p = await boot({shops:ownerEditor,hash:'#/social',confirmAnswer:()=>allow});
  const url=p.document.getElementById('social-url');
  url.value='facebook.com/test';
  url.dispatchEvent(new p.document.defaultView.Event('input',{bubbles:true}));
  assert.equal(await p.ctx.switchToShop(B),false);
  assert.equal(url.value,'facebook.com/test');
  allow=true;
  assert.equal(await p.ctx.switchToShop(B),true);
  assert.equal(url.value,'');
  assert.equal(p.document.getElementById('social-panel').hidden,true);
});

test('stale profile links must be explicitly cleared before scheduling',async()=>{
  const p=await boot({shops:ownerEditor,hash:'#/bai-viet',readExtra:{[A]:{state:{
    drafts:[{...draftA,targetUrls:['https://www.instagram.com/oldshop']}]
  }}},apiReply:{approve_post:OK_APPROVE}});
  await p.ctx.approveDraft('d_1');
  assert.equal(p.apiOf('approve_post').length,0);
  p.document.querySelector('[data-reset-targets]').click();
  await p.ctx.approveDraft('d_1');
  assert.deepEqual(p.apiOf('approve_post')[0].target_urls,[]);
});

test('a second destination selected while saving is sent on the next save',async()=>{
  const saveGate=gate();
  const socialLinks=['mai','hoa'].map(name=>({name,channel:'IG',url:'https://www.instagram.com/'+name}));
  const p=await boot({shops:ownerEditor,hash:'#/bai-viet',saveGate,readExtra:{[A]:{state:{
    settings:{socialLinks},drafts:[structuredClone(draftA)]
  }}}});
  p.ctx.selectDestination('d_1',socialLinks[0].url,true);
  await p.advance(450);
  p.ctx.selectDestination('d_1',socialLinks[1].url,true);
  saveGate.open();
  await settle();
  await p.advance(500);
  assert.deepEqual(p.saves().map(call=>call.state.drafts[0].targetUrls),
    [[socialLinks[0].url],socialLinks.map(x=>x.url)]);
});

// ---------------------------------------------------------------- auto-posting
const autoAccounts = [{ channel: 'IG', account_id: '9', name: '@shop', problem: null }, { channel: 'Threads', account_id: '8', name: '@shop', problem: 'Chưa cấp quyền' }];
const autoShop = (extra = {}) => ({ [A]: { auto: autoAccounts, state: { drafts: [draftA] }, ...extra } });
const editBox = (p, channel = 'IG') => p.document.querySelector(`#edit-post-auto [data-auto-channel="${channel}"]`);

test('auto-posting is off unless ticked, and Instagram cannot be ticked without a picture', async () => {
  const p = await boot({ shops: ownerEditor, readExtra: autoShop(), apiReply: { approve_post: OK_APPROVE } });
  p.ctx.switchTab('drafts');
  const box = p.document.querySelector('#drafts-list [data-auto-channel="IG"]');
  assert.ok(box.hasAttribute('disabled')); assert.equal(box.hasAttribute('checked'), false);
  await p.ctx.approveDraft('d_1');
  assert.equal('auto_accounts' in p.apiOf('approve_post')[0], false);
  assert.equal(p.calls.confirms.length, 0);
});
test('a ticked account is confirmed by name, then sent with a JPG picture', async () => {
  const withPicture = { state: { drafts: [{ ...draftA, productIds: ['p_1'] }], products: [{ ...productA, imagePath: A + '/pic.png' }] } };
  for (const agreed of [false, true]) {
    const p = await boot({ shops: ownerEditor, readExtra: autoShop(withPicture), apiReply: { approve_post: OK_APPROVE }, confirmAnswer: agreed });
    p.ctx.studioCloud.socialJpeg = async (path) => path.replace('.png', '.jpg');
    p.ctx.switchTab('drafts');
    const box = p.document.querySelector('#drafts-list [data-auto-channel="IG"]');
    assert.equal(box.hasAttribute('disabled'), false);
    box.checked = true;
    await p.ctx.approveDraft('d_1');
    assert.match(p.calls.confirms[0], /tự đăng công khai.*Instagram @shop/);
    const [call] = p.apiOf('approve_post');
    if (!agreed) { assert.equal(call, undefined); continue; }
    assert.deepEqual({ ...call.auto_accounts }, { IG: '9' });
    assert.equal(call.image_path, A + '/pic.jpg');
  }
});
test('editing can turn auto-posting off, and a posted channel is never offered again', async () => {
  const posts = [{ ...postA, image_path: A + '/pic.jpg', auto_accounts: { IG: '9' } }];
  const p = await boot({ shops: ownerEditor, readExtra: autoShop({ posts }) });
  await openPost(p);
  assert.ok(editBox(p).hasAttribute('checked'));
  editBox(p).checked = false;
  await p.ctx.saveEditedPostTime();
  assert.deepEqual({ ...p.apiOf('edit_post')[0].auto_accounts }, {});

  const q = await boot({ shops: ownerEditor, readExtra: autoShop({ posts: [{ ...posts[0], status: 'Sent', channels: ['IG', 'Threads'],
    publications: [{ channel: 'IG', state: 'published', permalink: 'javascript:alert(1)' }, { channel: 'Threads', state: 'failed', error: HOSTILE }] }] }) });
  q.ctx.setScheduleStatusFilter('Tất cả');
  const html = q.document.getElementById('schedule-list').innerHTML;
  assert.match(html, /Instagram: đã đăng/); assert.match(html, /Threads: chưa đăng được/);
  assert.doesNotMatch(html, /javascript:|<img src=x/);
  await openPost(q);
  assert.ok(editBox(q).hasAttribute('disabled'));
});
test('an editor is not offered auto-posting', async () => {
  const p = await boot({ shops: [{ workspace_id: A, shop_name: 'Shop', role: 'editor' }], readExtra: autoShop({ posts: [postA] }) });
  p.ctx.switchTab('drafts');
  assert.equal(p.document.querySelector('[data-auto-channel]'), null);
  await openPost(p);
  assert.equal(p.document.querySelector('[data-auto-channel]'), null);
});
