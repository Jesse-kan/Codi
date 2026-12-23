import test from 'node:test';
import assert from 'node:assert/strict';
import { POST_CHANGES, postChange, sheetStatus } from '../supabase/functions/_shared/studio_post_change.mjs';
import { WRITE_ACTIONS } from '../supabase/functions/_shared/studio_roles.mjs';

const at = '2099-01-01T13:00:00.000Z';

test('a text-only edit keeps the time and status, and cannot revive a cancelled post', () => {
  assert.deepEqual(postChange('edit_post', { caption: 'Giá mới' }), { patch: { caption: 'Giá mới' }, refuse: ['Published', 'Cancelled'] });
});

test('an edit with a new time schedules the post again, a cancelled one included', () => {
  assert.deepEqual(postChange('edit_post', { caption: 'C', scheduledAt: at }),
    { patch: { caption: 'C', scheduled_at: at, status: 'Scheduled' }, refuse: ['Published'] });
  assert.deepEqual(postChange('reschedule_post', { scheduledAt: at }), { patch: { scheduled_at: at, status: 'Scheduled' }, refuse: ['Published'] });
});

test('cancel and mark_published only touch the status, and a published post is final everywhere', () => {
  assert.deepEqual(postChange('cancel_post'), { patch: { status: 'Cancelled' }, refuse: ['Published', 'Cancelled'] });
  assert.deepEqual(postChange('mark_published'), { patch: { status: 'Published' }, refuse: ['Published', 'Cancelled'] });
  for (const action of POST_CHANGES) assert.ok(postChange(action, { caption: 'C', scheduledAt: at }).refuse.includes('Published'), action);
});

test('unknown actions throw, every change needs write rights, and Sheets reads Vietnamese', () => {
  assert.throws(() => postChange('delete_post'));
  assert.throws(() => postChange('reschedule_post'));
  for (const action of POST_CHANGES) assert.ok(WRITE_ACTIONS.includes(action), action);
  assert.equal(sheetStatus('Cancelled'), 'Đã hủy');
  assert.equal(sheetStatus('Sent'), 'Sent');
});
