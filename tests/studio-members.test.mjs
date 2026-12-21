// Studio roles: who may write. The Edge Function imports the same module, so this checks the real gate.
// The SQL side (approve / remove / last owner) is covered by supabase/tests/60_studio_members.test.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WRITE_ACTIONS, canWrite, writeRefusal } from '../supabase/functions/_shared/studio_roles.mjs';

const api = readFileSync(new URL('../supabase/functions/studio-api/index.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../studio-staging/index.html', import.meta.url), 'utf8');

test('owner and editor may write, viewer and unknown roles may not', () => {
  assert.equal(canWrite('owner'), true);
  assert.equal(canWrite('editor'), true);
  for (const role of ['viewer', '', 'admin', 'OWNER', null, undefined, {}]) assert.equal(canWrite(role), false, String(role));
});

test('viewer is refused with a Vietnamese message on every write action, but may read', () => {
  assert.equal(writeRefusal('viewer', 'read'), null);
  for (const action of WRITE_ACTIONS) {
    const message = writeRefusal('viewer', action);
    assert.match(message, /chỉ xem/, action);
    assert.equal(writeRefusal('editor', action), null, action);
    assert.equal(writeRefusal('owner', action), null, action);
  }
});

test('an unknown action or unknown role is not let through by the gate', () => {
  assert.ok(writeRefusal('viewer', 'something_new'));
  assert.ok(writeRefusal(null, 'save'));
  assert.ok(writeRefusal('stranger', 'save'));
});

test('studio-api runs the gate before any write action is handled', () => {
  const gate = api.indexOf('writeRefusal(role');
  assert.ok(gate > 0, 'gate call missing');
  const start = api.indexOf('const role = await writer(req, workspace)');
  assert.ok(start > 0 && start < gate);
  const handled = [...api.matchAll(/body\.action === "([a-z_]+)"/g)].filter(m => m.index > start).map(m => [m[1], m.index]);
  assert.ok(handled.length >= 5, 'expected the write actions to be found');
  const before = new Set(['read']);
  for (const [action, index] of handled) {
    if (before.has(action)) continue;
    assert.ok(WRITE_ACTIONS.includes(action), `${action} is handled but is not in WRITE_ACTIONS`);
    assert.ok(index > gate, `${action} is handled before the role gate`);
  }
  assert.match(api, /need\(!refusal, refusal as string, 403\)/);
  assert.match(api, /const role = await writer\(req, workspace\)/);
});

test('the Studio page hides write buttons for a viewer and talks to the member RPCs', () => {
  assert.match(page, /body\.role-viewer \[data-write\]/);
  for (const id of ['btn-delete-product']) assert.match(page, new RegExp(`data-write id="${id}"`));
  for (const rpc of ['request_studio_access', 'list_studio_access', 'decide_studio_access',
    'list_studio_members', 'set_studio_member_role', 'remove_studio_member']) {
    assert.ok(page.includes(`"${rpc}"`), rpc);
  }
  for (const text of ['Thành viên và quyền', 'Kiểm tra lại', 'Tạo mã mời', 'Đăng nhập']) {
    assert.ok(page.includes(text), text);
  }
  const login = readFileSync(new URL('../don-hang-staging/auth.mjs',import.meta.url),'utf8');
  assert.match(login,/signInWithPassword/);
  assert.match(login,/auth\.signUp\(/);
  assert.match(login,/accept_codi_invite/);
  assert.match(page,/issue_codi_invite/);
  assert.doesNotMatch(page,/signInWithOtp|auth\.signUp/);
});

test('every id the members code reads exists in the page', () => {
  const ids = new Set([...page.matchAll(/\bid="([^"$]+)"/g)].map(m => m[1]));
  const wanted = ['studio-login', 'studio-login-form', 'invite-email','invite-role','invite-code','studio-login-status', 'studio-pending',
    'studio-pending-title', 'studio-pending-text', 'studio-pending-email', 'studio-pending-check',
    'studio-pending-status', 'studio-members', 'studio-pending-list', 'studio-pending-count',
    'studio-member-list', 'studio-members-status', 'settings-nav-badge', 'studio-account',
    'studio-account-info', 'studio-password-form', 'studio-new-password'];
  for (const id of wanted) assert.ok(ids.has(id), `missing #${id}`);
});
