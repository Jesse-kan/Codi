// Multi-shop scope for studio-api. The pure decisions live in _shared/studio_scope.mjs (no Deno needed);
// a source-reading test makes sure index.ts really calls them (the Deno.serve part cannot run on this machine).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  memberDecision, ingestScope, syncNote, WORKSPACE_ID_PATTERN,
} from '../supabase/functions/_shared/studio_scope.mjs';

const api = readFileSync(new URL('../supabase/functions/studio-api/index.ts', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../supabase/README.md', import.meta.url), 'utf8');

const SHOP_A = 'f59a35e3-2280-4a29-91cd-1fbbf530f545';
const SHOP_B = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';

test('a member of shop B is let in with their own role', () => {
  for (const role of ['owner', 'editor', 'viewer']) {
    const out = memberDecision({ role });
    assert.equal(out.ok, true);
    assert.equal(out.role, role);
  }
});

test('every decision carries the same four fields', () => {
  const keys = ['message', 'ok', 'role', 'status'];
  for (const out of [memberDecision({ role: 'owner' }), memberDecision(null)]) assert.deepEqual(Object.keys(out).sort(), keys);
  for (const out of [ingestScope(SHOP_A, SHOP_A), ingestScope(SHOP_B, SHOP_A)]) {
    assert.ok(['ok', 'status', 'message'].every(k => k in out), JSON.stringify(out));
  }
});

test('someone who is not a member of that shop gets 403, whatever shop it is', () => {
  for (const none of [null, undefined, false, {}, { role: '' }, { role: 5 }]) {
    const out = memberDecision(none);
    assert.equal(out.ok, false, JSON.stringify(none));
    assert.equal(out.status, 403);
    assert.match(out.message, /chưa được cấp quyền/);
  }
});

test('workspace id pattern accepts only a 36 char uuid-like string', () => {
  assert.equal(WORKSPACE_ID_PATTERN.test(SHOP_A), true);
  assert.equal(WORKSPACE_ID_PATTERN.test(SHOP_B), true);
  for (const bad of ['', 'abc', SHOP_A + 'x', SHOP_A.toUpperCase(), '../' + SHOP_A, SHOP_A.slice(1)]) {
    assert.equal(WORKSPACE_ID_PATTERN.test(bad), false, bad);
  }
});

test('javis_ingest stays limited to the one configured shop', () => {
  assert.equal(ingestScope(SHOP_A, SHOP_A).ok, true);
  const other = ingestScope(SHOP_B, SHOP_A);
  assert.equal(other.ok, false);
  assert.equal(other.status, 403);
});

test('javis_ingest fails closed when the configured shop is missing or empty', () => {
  for (const configured of ['', undefined, null, '   ']) {
    const out = ingestScope(SHOP_A, configured);
    assert.equal(out.ok, false, String(configured));
    assert.equal(out.status, 403);
  }
  // an empty workspace must never match an empty config
  assert.equal(ingestScope('', '').ok, false);
});

test('only the bridge shop is told its posts reach Sheets and Telegram', () => {
  const same = syncNote(SHOP_A, SHOP_A);
  assert.equal(same.synced, true);
  assert.match(same.message, /Google Sheets/);
  const other = syncNote(SHOP_B, SHOP_A);
  assert.equal(other.synced, false);
  assert.match(other.message, /chưa nối/);
  assert.match(other.message, /không tự đồng bộ/);
  // no bridge shop configured at all: nothing syncs, and it says so
  assert.equal(syncNote(SHOP_A, '').synced, false);
  assert.equal(syncNote(SHOP_A, undefined).synced, false);
});

test('the sync note never uses the em dash', () => {
  for (const out of [syncNote(SHOP_A, SHOP_A), syncNote(SHOP_B, SHOP_A)]) assert.equal(out.message.includes(String.fromCharCode(0x2014)), false);
});

// ---- wiring: index.ts must use the pure decisions (a coarse net, the pure functions are the real guard) ----

test('index.ts no longer rejects every shop but one before the member check', () => {
  // The configured shop may be compared only inside the pure helpers: no line of index.ts may compare the
  // request workspace with the configured shop directly, in any spelling.
  const compares = api.split('\n').filter(line =>
    /\bworkspace\s*[!=]==?\s*(env\(|bridgeWorkspace\(\))/.test(line) ||
    /(env\("STUDIO_WORKSPACE_ID"\)|bridgeWorkspace\(\))\s*[!=]==?\s*workspace\b/.test(line));
  assert.deepEqual(compares, [], 'the blanket single-shop check is back');
});

test('studio_members and the shop check really stop the request, not just get computed', () => {
  assert.ok(api.includes('need(decision.ok, String(decision.message), decision.status)'), 'writer() ignores memberDecision');
  assert.ok(api.includes('need(scope.ok, String(scope.message), scope.status)'), 'javis_ingest ignores ingestScope');
});

test('every shop-scoped query and path stays tied to the request shop', () => {
  assert.ok(api.includes('value.startsWith(workspace + "/")'), 'imagePath lost its shop prefix');
  const update = api.slice(api.indexOf('const updated = data(await db.from("studio_posts").update('));
  assert.ok(update.slice(0, 600).includes('.eq("workspace_id", workspace).eq("id", id)'), 'reschedule/mark_published lost the shop filter');
});

test('the bridge shop id is trimmed once, and claim and the notes use the same value', () => {
  assert.ok(api.includes('const bridgeWorkspace = () => env("STUDIO_WORKSPACE_ID").trim();'));
  assert.equal((api.match(/env\("STUDIO_WORKSPACE_ID"\)/g) || []).length, 1, 'read the env in one place only');
});

test('writer() decides membership through memberDecision', () => {
  const writer = api.slice(api.indexOf('async function writer('), api.indexOf('// One model call'));
  assert.ok(writer.includes('memberDecision('), 'writer() must call memberDecision');
  assert.ok(writer.includes('.eq("workspace_id", workspace)'), 'writer() must look the member up for THIS shop');
  assert.ok(writer.includes('.eq("user_id", identity.user.id)'));
});

test('the javis_ingest branch keeps its own shop check, before it writes', () => {
  const start = api.indexOf('if (body.action === "javis_ingest")');
  const end = api.indexOf('const role = await writer(', start);
  assert.ok(start > 0 && end > start, 'javis_ingest branch not found');
  const branch = api.slice(start, end);
  assert.ok(branch.includes('ingestScope(workspace, bridgeWorkspace())'), 'javis_ingest lost its shop check');
  assert.ok(branch.indexOf('ingestScope(') < branch.indexOf('studio_inbox'), 'the check must come before the insert');
});

test('no write action can run before writer() has checked the member', () => {
  const writerCall = api.indexOf('const role = await writer(');
  assert.ok(writerCall > 0);
  for (const action of ['"save"', '"approve_post"', '"reschedule_post"', '"edit_post"', '"analyze_image"']) {
    const first = api.indexOf('body.action === ' + action);
    assert.ok(first > writerCall, action + ' is handled before writer()');
  }
  assert.ok(api.indexOf('POST_CHANGES.includes(body.action)') > writerCall, 'post changes are handled before writer()');
});

test('approve_post tells a shop without the bridge that its posts do not sync', () => {
  assert.ok(api.includes('syncNote(workspace, bridgeWorkspace())'));
  assert.ok(api.includes('const bridgeWorkspace = () => env("STUDIO_WORKSPACE_ID")'), 'one place names the bridge shop');
  assert.equal(api.includes('message: "Đã lưu lịch. Đang chờ đồng bộ Google Sheets."'), false,
    'the fixed message would lie for a shop without the bridge');
});

test('drain and tick still claim only the bridge shop', () => {
  assert.ok(api.includes('studio_claim", { shop: bridgeWorkspace()'));
});

test('README no longer calls studio-api single-shop and still names the two limits', () => {
  assert.equal(/Known limit: studio-api is single-shop/.test(readme), false);
  assert.match(readme, /STUDIO_WORKSPACE_ID/);
  assert.match(readme, /javis_ingest/);
});
