// Auto-posting: what is sent to Meta, and above all what is never sent twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionProblem, contentProblem, current, outcome, publish, threadsLength } from '../supabase/functions/_shared/studio_publish.mjs';

const LOST = Symbol('lost');
// Each step: [url pattern, reply]. A reply is a body, {status, body} or LOST (no answer).
function fake(...steps) {
  const calls = [];
  const send = async (url, options) => {
    const body = options.body ? Object.fromEntries(options.body) : null;
    calls.push({ url, body });
    assert.equal(options.redirect, 'error');
    assert.doesNotMatch(url, /TOKEN/, 'the token never goes in the address');
    const [pattern, reply] = steps.shift() ?? assert.fail('unexpected call ' + url);
    assert.match(url, pattern);
    if (reply === LOST) throw new TypeError('network');
    return Response.json(reply.body ?? reply, { status: reply.body ? reply.status : 200 });
  };
  return { calls, send, left: steps };
}
async function run(channel, steps, extra = {}) {
  const saved = [], net = fake(...steps);
  const result = await publish({ channel, account: '77', token: 'TOKEN', caption: 'Xin chào', image: 'https://x.test/a.jpg', row: null,
    save: async (p) => { saved.push({ ...p, after: net.calls.length }); }, send: net.send, wait: async () => {}, ...extra });
  assert.equal(net.left.length, 0, 'every expected call was made');
  return { result, saved, calls: net.calls };
}
const refused = (code, extra = {}) => ({ status: 400, body: { error: { code, message: 'secret detail', ...extra } } });

test('Facebook: a photo post, saved as publishing before the one public call', async () => {
  const { result, saved, calls } = await run('FB', [[/v27\.0\/77\/photos$/, { id: '5', post_id: '77_9' }], [/\/77_9\?fields=permalink_url$/, { permalink_url: 'https://www.facebook.com/p/9' }]]);
  assert.deepEqual(calls[0].body, { url: 'https://x.test/a.jpg', caption: 'Xin chào', access_token: 'TOKEN' });
  assert.deepEqual(saved, [{ state: 'publishing', after: 0 }]);
  assert.deepEqual(result, { state: 'published', remote_id: '77_9', permalink: 'https://www.facebook.com/p/9', error: null });
});
test('Facebook: text only uses feed, and a missing link does not undo a published post', async () => {
  const { result, calls } = await run('FB', [[/\/77\/feed$/, { id: '77_9' }], [/fields=permalink_url/, LOST]], { image: '' });
  assert.equal(calls[0].body.message, 'Xin chào');
  assert.equal(result.state, 'published'); assert.equal(result.permalink, null);
});
test('Facebook: a clear refusal is failed; a lost or unclear answer is unknown', async () => {
  const no = await run('FB', [[/photos/, refused(200)]]);
  assert.equal(no.result.state, 'failed'); assert.doesNotMatch(no.result.error, /secret/);
  for (const reply of [LOST, { status: 500, body: {} }, refused(1), refused(99, { is_transient: true }), { nothing: true }])
    assert.equal((await run('FB', [[/photos/, reply]])).result.state, 'unknown');
  assert.equal((await run('FB', [], { row: { state: 'publishing' } })).result.state, 'unknown', 'a run that died is not repeated');
});

const flow = {
  IG: { make: /v27\.0\/77\/media$/, status: /\/11\?fields=status_code$/, go: /\/77\/media_publish$/, key: 'status_code' },
  Threads: { make: /threads\.net\/v1\.0\/77\/threads$/, status: /\/11\?fields=status$/, go: /\/77\/threads_publish$/, key: 'status' },
};
for (const [channel, f] of Object.entries(flow)) {
  test(channel + ': container, wait until ready, save, publish', async () => {
    const { result, saved, calls } = await run(channel, [[f.make, { id: '11' }], [f.status, { [f.key]: 'IN_PROGRESS' }], [f.status, { [f.key]: 'FINISHED' }],
      [f.go, { id: '22' }], [/\/22\?fields=permalink$/, { permalink: 'https://p.test/22' }]]);
    assert.equal(calls[0].body.image_url, 'https://x.test/a.jpg');
    assert.equal(calls[0].body[channel === 'IG' ? 'caption' : 'text'], 'Xin chào');
    assert.equal(calls[3].body.creation_id, '11');
    assert.deepEqual(saved, [{ state: 'container', container_id: '11', after: 1 }, { state: 'publishing', container_id: '11', after: 3 }]);
    assert.equal(result.state, 'published'); assert.equal(result.permalink, 'https://p.test/22');
  });
  test(channel + ': an earlier container is reused, a slow one waits for the next run', async () => {
    const row = { state: 'container', container_id: '11' };
    const slow = await run(channel, Array(8).fill([f.status, { [f.key]: 'IN_PROGRESS' }]), { row });
    assert.equal(slow.result, null); assert.deepEqual(slow.saved, []);
    assert.equal((await run(channel, [[f.make, LOST]])).result, null, 'nothing is public yet, so try again');
    assert.equal((await run(channel, [[f.status, { [f.key]: 'ERROR' }]], { row })).result.state, 'failed');
  });
  test(channel + ': a lost publish answer is settled by asking Meta, never by publishing again', async () => {
    const before = [[f.make, { id: '11' }], [f.status, { [f.key]: 'FINISHED' }], [f.go, LOST]];
    assert.equal((await run(channel, [...before, [f.status, { [f.key]: 'PUBLISHED' }]])).result.state, 'published');
    assert.equal((await run(channel, [...before, [f.status, { [f.key]: 'FINISHED' }]])).result.state, 'unknown');
    const row = { state: 'publishing', container_id: '11' };
    assert.equal((await run(channel, [[f.status, { [f.key]: 'PUBLISHED' }]], { row })).result.state, 'published');
    assert.equal((await run(channel, [[f.status, LOST]], { row })).result.state, 'unknown');
  });
  test(channel + ': losing the post before the public call stops it', async () => {
    await assert.rejects(run(channel, [[f.make, { id: '11' }], [f.status, { [f.key]: 'FINISHED' }]],
      { save: async (p) => { if (p.state === 'publishing') throw new Error('Lease lost.'); } }), /Lease lost/);
  });
}
test('Threads posts text without a picture', async () => {
  const { calls } = await run('Threads', [[/threads$/, { id: '11' }], [/status/, { status: 'FINISHED' }], [/publish/, { id: '22' }], [/permalink/, {}]], { image: '' });
  assert.equal(calls[0].body.media_type, 'TEXT'); assert.equal('image_url' in calls[0].body, false);
});

test('content limits are told before saving', () => {
  assert.match(contentProblem('IG', 'c', null), /cần có ảnh/);
  assert.match(contentProblem('FB', 'c', 'a.png'), /JPG/);
  assert.equal(contentProblem('IG', 'c', 'a.jpg'), null);
  assert.match(contentProblem('IG', '#a '.repeat(31), 'a.jpg'), /30 hashtag/);
  assert.equal(contentProblem('Threads', 'ă'.repeat(500), null), null);
  assert.match(contentProblem('Threads', 'ă'.repeat(501), null), /500/);
  assert.equal(threadsLength('a🔥'), 5);
});
test('a connection must be alive and allowed to post', () => {
  const ok = { status: 'ok', expires_at: null, scopes: ['threads_basic', 'threads_content_publish'] };
  assert.equal(connectionProblem('Threads', ok), null);
  assert.match(connectionProblem('Threads', { ...ok, scopes: ['threads_basic'] }), /quyền đăng bài/);
  assert.match(connectionProblem('Threads', { ...ok, scopes: null }), /quyền đăng bài/);
  assert.match(connectionProblem('Threads', { ...ok, expires_at: '2020-01-01T00:00:00Z' }), /kết nối lại/);
  assert.match(connectionProblem('Threads', null), /Chưa kết nối/);
});
test('outcome: only a fully posted post is complete, and an edit forgets failures but not published channels', () => {
  const post = { channels: ['IG', 'FB'], revision: 2, auto_accounts: { IG: '1', FB: '2' } };
  const rows = [{ channel: 'FB', state: 'published', revision: 1, permalink: 'https://f.test/1' }, { channel: 'IG', state: 'failed', revision: 1, error: 'x' }];
  assert.deepEqual(current(post, rows).map((r) => r.channel), ['FB']);
  assert.equal(outcome(post, rows).pending, true);
  const failed = outcome(post, [rows[0], { ...rows[1], revision: 2 }]);
  assert.equal(failed.pending, false); assert.equal(failed.complete, false);
  assert.match(failed.lines.join('\n'), /Instagram: cần tự đăng \(x\)\nFacebook Page: đã đăng https/);
  assert.equal(outcome({ ...post, auto_accounts: { FB: '2' } }, rows).complete, false, 'Instagram is still to be posted by hand');
  assert.equal(outcome(post, [rows[0], { channel: 'IG', state: 'published', revision: 2 }]).complete, true);
});
