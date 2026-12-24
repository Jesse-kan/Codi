import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, conclusions, engagement, ranges, resultsHtml, timeSlot, typicalEngagement, verdict } from '../don-hang-staging/results.mjs';
import { readStats } from '../supabase/functions/_shared/studio_stats.mjs';

const now = new Date('2026-12-24T06:00:00Z');
const post = (id, o = {}) => ({ id, line: 'Đồ ngủ', caption: 'Bài ' + id, channels: ['FB'], at: '2026-12-10T03:00:00Z', status: 'Published', product_ids: [], links: {}, ...o });
const line = (o = {}) => ({ product_id: 'k1', name: 'Váy', qty: 1, total: 120000, unit_price: 100000, ship_fee: 0, fee_type: 'vnd', fee_val: 20000, ...o });
const order = (id, o = {}) => ({ id, code: id, status: 'completed', total: 120000, profit: 20000, rate: 1, kind: 'post', post_id: 'a', channel: 'FB', items: [line()], ...o });
const run = (d) => analyse({ products: [{ id: 'k1', name: 'Váy ngủ lụa' }], ...d }, { from: '2026-11-25', now });

test('only confirmed money counts; pending is shown apart; cancelled is ignored', () => {
  const a = run({ posts: [post('a'), post('b')], orders: [order('1'), order('2', { status: 'deposited', post_id: 'b', profit: 50000 }), order('3', { status: 'pending' }), order('4', { status: 'cancelled' })] });
  assert.deepEqual(a.posts.map((p) => [p.id, p.orders, p.profit, p.pending]), [['b', 1, 50000, 0], ['a', 1, 20000, 1]]);
  assert.deepEqual([a.sum.orders, a.sum.pending, a.sum.fromPosts], [2, 1, 2]);
});

test('unknown source is counted and listed, never spread over posts', () => {
  const a = run({ posts: [post('a')], orders: [order('1', { kind: null, post_id: null, channel: null }), order('2', { kind: 'other', post_id: null, channel: null }), order('3', { kind: null, status: 'cancelled' })] });
  assert.deepEqual([a.sum.unknown, a.sum.other, a.sum.fromPosts, a.posts[0].orders], [1, 1, 0, 0]);
  assert.deepEqual(a.unlinked.map((o) => o.id), ['1']);
  assert.match(conclusions(a)[0], /chưa đơn nào được ghi là đến từ bài/);
});

test('products: wardrobe link wins over the typed name, two lines of one order are one order', () => {
  const a = run({ posts: [post('a')], orders: [order('1', { items: [line(), line({ name: 'Váy đỏ', qty: 2 }), line({ product_id: null, name: 'Mũ' })] }), order('2', { kind: 'other', items: [line({ product_id: 'gone', name: ' mũ ' })] })] });
  assert.deepEqual(a.products.map((g) => [g.name, g.qty, g.orders, g.fromPosts, g.linked]), [['Váy ngủ lụa', 3, 1, 1, true], ['Mũ', 2, 2, 1, false]]);
  assert.equal(a.products[0].profit, 20000 + 40000);
  assert.deepEqual(a.posts[0].sold, [['Váy ngủ lụa', 3], ['Mũ', 1]]);
});

test('kinds: orders per post, older posts left out, channel only from orders that name it', () => {
  const a = run({
    posts: [post('a', { channels: ['FB', 'IG'] }), post('b', { line: 'Nam', at: '2026-12-10T13:00:00Z' }), post('c'), post('old', { line: 'Cũ', at: '2026-09-01T03:00:00Z' })],
    orders: [order('1'), order('2', { channel: null }), order('3', { post_id: 'old' })],
  });
  assert.deepEqual(a.kinds.lines.map((k) => [k.name, k.posts, k.rate]), [['Đồ ngủ', 2, 1], ['Nam', 1, 0]]);
  assert.deepEqual(a.kinds.channels.map((k) => [k.name, k.posts, k.orders]), [['Facebook', 3, 1], ['Instagram', 1, 0]]);
  assert.deepEqual(a.kinds.slots.map((k) => k.name), ['Sáng (5h-11h)', 'Tối (18h-5h)']);
});

test('time slots and ranges use Vietnam time', () => {
  assert.equal(timeSlot('2026-12-10T22:30:00Z'), 'Sáng (5h-11h)');
  assert.equal(timeSlot('2026-12-10T05:00:00Z'), 'Trưa (11h-14h)');
  assert.deepEqual(ranges(new Date('2026-12-23T18:00:00Z'))[0].slice(1), ['2026-11-25', '2026-12-24']);
});

test('small samples are flagged, and no longer once there are enough orders', () => {
  const many = (n) => run({ posts: [post('a')], orders: Array.from({ length: n }, (_, i) => order(String(i))) });
  assert.match(conclusions(many(9)).join(' '), /gợi ý, chưa phải kết luận/);
  assert.doesNotMatch(conclusions(many(10)).join(' '), /gợi ý/);
});

test('verdict: fresh posts are not judged; high engagement without orders stands out', () => {
  const p = (o) => ({ orders: 0, pending: 0, fresh: false, ...o });
  assert.equal(verdict(p({ fresh: true }))[0], 'Mới đăng');
  assert.equal(verdict(p())[0], 'Chưa ra đơn');
  assert.equal(verdict(p({ orders: 2, fresh: true }))[0], 'Bán tốt');
  assert.equal(verdict(p(), { FB: { likes: 30, comments: 0 } }, 10)[0], 'Nhiều tương tác, chưa ra đơn');
  assert.equal(typicalEngagement({ a: { FB: { likes: 9, comments: 0 } } }), 0);
  assert.equal(engagement({ FB: null }), null);
});

test('html escapes shop text and refuses non-https links', () => {
  const html = resultsHtml(run({ posts: [post('a', { caption: '<img src=x onerror=1>', links: { FB: 'javascript:1', IG: 'https://i.com/p' } })], orders: [order('1', { items: [line({ product_id: null, name: '<b>x' })] })] }));
  assert.ok(!html.includes('<img') && !html.includes('<b>x') && !html.includes('javascript:'));
  assert.ok(html.includes('https://i.com/p'));
});

test('readStats: Facebook, Instagram, and every failure is null rather than zero', async () => {
  const calls = [], send = (body, ok = true) => async (url, o) => { calls.push([url, o]); return { ok, json: async () => body }; };
  const go = (channel, body, ok, id = '1_2') => readStats({ channel, id, token: 'SECRET', send: send(body, ok) });
  assert.deepEqual(await go('FB', { reactions: { summary: { total_count: 5 } }, comments: { summary: { total_count: 2 } } }), { likes: 5, comments: 2, shares: 0 });
  assert.deepEqual(await go('IG', { like_count: 7, comments_count: 0 }), { likes: 7, comments: 0, shares: null });
  assert.ok(calls.every(([url, o]) => !url.includes('SECRET') && o.headers.Authorization === 'Bearer SECRET'));
  assert.equal(await go('IG', { error: { code: 10 } }, false), null);
  assert.equal(await go('FB', {}), null);
  const before = calls.length;
  assert.equal(await go('Threads', {}), null);
  assert.equal(await go('FB', {}, true, '../me'), null);
  assert.equal(calls.length, before);
  assert.equal(await readStats({ channel: 'FB', id: '1', token: 't', send: async () => { throw new Error('x'); } }), null);
});
