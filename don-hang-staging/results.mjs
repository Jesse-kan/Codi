// "Hiệu quả bài đăng": which posts, products and kinds of post bring orders. Numbers come from post_results
// (orders placed in the period); likes and comments are read live from Meta and may be missing.
import { itemSubtotalVnd } from '../shared/money.mjs';

const DAY = 86400000;
export const NEW_DAYS = 7;      // a younger post has not had time to sell
export const MIN_ORDERS = 10;   // below this the ranking is a hint, not a conclusion
const CHANNELS = { FB: 'Facebook', IG: 'Instagram', Threads: 'Threads' };
const vnDate = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString();

export function ranges(now = new Date()) {
  const today = vnDate(now.toISOString()).slice(0, 10);
  const back = (n) => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);
  return [['30 ngày', back(29), today], ['90 ngày', back(89), today], ['1 năm', back(364), today]];
}

export function timeSlot(iso) {
  const h = Number(vnDate(iso).slice(11, 13));
  return h >= 5 && h < 11 ? 'Sáng (5h-11h)' : h >= 11 && h < 14 ? 'Trưa (11h-14h)' : h >= 14 && h < 18 ? 'Chiều (14h-18h)' : 'Tối (18h-5h)';
}

const tally = () => ({ orders: 0, revenue: 0, profit: 0 });
const add = (t, revenue, profit) => { t.orders += 1; t.revenue += revenue; t.profit += profit; };
const best = (a, b) => b.orders - a.orders || b.profit - a.profit || b.revenue - a.revenue;

export function analyse({ products = [], orders = [], posts = [] }, { from, now = new Date() } = {}) {
  const names = new Map(products.map((p) => [p.id, p.name]));
  const byPost = new Map(posts.map((p) => [p.id, {
    ...p, ...tally(), pending: 0, sold: new Map(), fresh: now - Date.parse(p.at) < NEW_DAYS * DAY,
    inPeriod: !from || vnDate(p.at).slice(0, 10) >= from,
    names: (p.product_ids ?? []).map((id) => names.get(id)).filter(Boolean),
  }]));
  const goods = new Map(), sum = { ...tally(), fromPosts: 0, other: 0, unknown: 0, pending: 0 };
  const unlinked = [];
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    const post = o.kind === 'post' ? byPost.get(o.post_id) : null;
    if (!o.kind) unlinked.push(o);
    // Only money already confirmed counts as a sale.
    if (o.status !== 'deposited' && o.status !== 'completed') { sum.pending += 1; if (post) post.pending += 1; continue; }
    const total = Number(o.total) || 0, profit = Number(o.profit) || 0;
    add(sum, total, profit);
    if (o.kind === 'post') sum.fromPosts += 1; else if (o.kind) sum.other += 1; else sum.unknown += 1;
    if (post) add(post, total, profit);
    const seen = new Set();
    for (const i of o.items ?? []) {
      const linked = names.has(i.product_id), key = linked ? i.product_id : 'name:' + String(i.name ?? '').trim().toLowerCase();
      const g = goods.get(key) ?? { ...tally(), key, linked, name: linked ? names.get(i.product_id) : String(i.name ?? '').trim() || 'Món chưa đặt tên', qty: 0, fromPosts: 0 };
      const line = itemSubtotalVnd({ qty: i.qty, unitPrice: i.unit_price, shipFee: i.ship_fee, feeType: i.fee_type, feeVal: i.fee_val }, Number(o.rate) || 0);
      const first = !seen.has(key);
      seen.add(key);
      g.orders += first ? 1 : 0; g.fromPosts += first && post ? 1 : 0;
      g.qty += Number(i.qty) || 0; g.revenue += Number(i.total) || 0; g.profit += line.profitVnd;
      goods.set(key, g);
      if (post) post.sold.set(g.name, (post.sold.get(g.name) ?? 0) + (Number(i.qty) || 0));
    }
  }
  const rows = [...byPost.values()].map((p) => ({ ...p, sold: [...p.sold].sort((a, b) => b[1] - a[1]) }))
    .sort((a, b) => best(a, b) || Date.parse(b.at) - Date.parse(a.at));

  // Kinds compare posts published in the period only: an older post appears here just because it sold, which would flatter its kind.
  const current = rows.filter((p) => p.inPeriod);
  const kind = (of) => {
    const map = new Map();
    for (const p of current) for (const name of of(p)) {
      const k = map.get(name) ?? { name, posts: 0, ...tally() };
      k.posts += 1; k.orders += p.orders; k.revenue += p.revenue; k.profit += p.profit; map.set(name, k);
    }
    return [...map.values()].map((k) => ({ ...k, rate: k.orders / k.posts })).sort((a, b) => b.rate - a.rate || best(a, b));
  };
  // A channel is credited only by orders that say which one; the same post usually runs on several.
  const byId = new Map(current.map((p) => [p.id, p])), channels = new Map();
  for (const p of current) for (const c of p.channels ?? []) channels.set(c, { ...(channels.get(c) ?? { name: CHANNELS[c] ?? c, ...tally(), posts: 0 }), posts: (channels.get(c)?.posts ?? 0) + 1 });
  for (const o of orders) if (['deposited', 'completed'].includes(o.status) && o.kind === 'post' && byId.has(o.post_id) && channels.has(o.channel)) add(channels.get(o.channel), Number(o.total) || 0, Number(o.profit) || 0);

  return {
    sum, unlinked, posts: rows, products: [...goods.values()].sort((a, b) => b.qty - a.qty || b.profit - a.profit),
    kinds: {
      lines: kind((p) => [p.line || 'Chưa phân loại']), slots: kind((p) => [timeSlot(p.at)]),
      channels: [...channels.values()].map((k) => ({ ...k, rate: k.orders / k.posts })).sort((a, b) => b.rate - a.rate || best(a, b)),
    },
  };
}

/** Total likes, comments and shares over the channels that answered; null when none did. */
export function engagement(stats) {
  const read = Object.values(stats ?? {}).filter(Boolean);
  return read.length ? read.reduce((s, x) => ({ likes: s.likes + (x.likes || 0), comments: s.comments + (x.comments || 0), shares: s.shares + (x.shares || 0) }), { likes: 0, comments: 0, shares: 0 }) : null;
}

export function verdict(post, stats, typical = 0) {
  if (post.orders >= 2) return ['Bán tốt', 'good'];
  if (post.orders === 1) return ['Có đơn', 'good'];
  if (post.pending) return ['Đang chờ cọc', 'wait'];
  if (post.fresh) return ['Mới đăng', 'wait'];
  const e = engagement(stats);
  return e && typical > 0 && e.likes + e.comments >= 2 * typical ? ['Nhiều tương tác, chưa ra đơn', 'warn'] : ['Chưa ra đơn', 'none'];
}

/** Median likes + comments, so one hit does not set the bar. */
export function typicalEngagement(stats) {
  const all = Object.values(stats ?? {}).map(engagement).filter(Boolean).map((e) => e.likes + e.comments).sort((a, b) => a - b);
  return all.length < 4 ? 0 : all[Math.floor((all.length - 1) / 2)];
}

const money = (n) => Math.round(n).toLocaleString('vi-VN') + 'đ';
const rate = (n) => n.toLocaleString('vi-VN', { maximumFractionDigits: 1 });
const short = (p) => { const t = String(p.caption ?? '').trim().split('\n')[0]; return t.length > 60 ? t.slice(0, 59).trimEnd() + '…' : t || p.line || 'Bài không có chữ'; };

/** Plain sentences for the top of the screen, most useful first. */
export function conclusions(a) {
  const { sum, posts, products, kinds } = a, out = [];
  if (!sum.orders) return ['Kỳ này chưa có đơn nào đã nhận cọc, nên chưa đánh giá được bài nào bán được hàng.'];
  if (!sum.fromPosts) out.push(`Có ${sum.orders} đơn đã nhận cọc nhưng chưa đơn nào được ghi là đến từ bài đăng.`);
  else {
    const top = posts[0];
    out.push(`Bài ra nhiều đơn nhất: "${short(top)}", ${top.orders} đơn, lãi ${money(top.profit)}.`);
    const line = kinds.lines.filter((k) => k.orders);
    if (line.length && kinds.lines.length > 1) out.push(`Tuyến đồ ra đơn tốt nhất: ${line[0].name}, trung bình ${rate(line[0].rate)} đơn mỗi bài (${line[0].posts} bài).`);
  }
  if (products.length) out.push(`Món bán chạy nhất: ${products[0].name}, ${products[0].qty} cái, lãi ${money(products[0].profit)}.`);
  if (sum.fromPosts && sum.fromPosts < MIN_ORDERS) out.push(`Mới có ${sum.fromPosts} đơn gắn với bài, nên coi đây là gợi ý, chưa phải kết luận chắc chắn.`);
  return out;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const day = (iso) => { const d = vnDate(iso); return `${d.slice(8, 10)}/${d.slice(5, 7)} ${d.slice(11, 16)}`; };
const TOP = 20;

function postHtml(p, stats, typical) {
  const [label, tone] = verdict(p, stats, typical), e = engagement(stats);
  const links = Object.entries(p.links ?? {}).filter(([, url]) => /^https:\/\//.test(url));
  return `<article class="card" data-post="${esc(p.id)}">
    <div class="row between"><strong>${esc(short(p))}</strong><span class="badge rs-${tone}">${esc(label)}</span></div>
    <div class="muted small">${esc([p.line, day(p.at), (p.channels ?? []).map((c) => CHANNELS[c] ?? c).join(', ')].filter(Boolean).join(' · '))}</div>
    <div class="rs-nums"><span><b>${p.orders}</b> đơn</span><span><b>${money(p.revenue)}</b> doanh thu</span><span><b>${money(p.profit)}</b> lãi</span></div>
    ${p.pending ? `<div class="small">${p.pending} đơn đang chờ cọc, chưa tính vào doanh thu.</div>` : ''}
    ${p.sold.length ? `<div class="small">Đã bán: ${esc(p.sold.map(([n, q]) => `${n} (${q})`).join(', '))}</div>` : p.names.length ? `<div class="small muted">Món trong bài: ${esc(p.names.join(', '))}</div>` : ''}
    ${e ? `<div class="small">${e.likes} thích · ${e.comments} bình luận${e.shares ? ` · ${e.shares} chia sẻ` : ''}</div>` : ''}
    ${p.status !== 'Published' ? '<div class="small muted">Bài này chưa được xác nhận là đã đăng.</div>' : ''}
    ${links.length ? `<div class="row">${links.map(([c, url]) => `<a class="btn btn-link" target="_blank" rel="noopener" href="${esc(url)}">Xem trên ${esc(CHANNELS[c] ?? c)}</a>`).join('')}</div>` : ''}
  </article>`;
}

function kindHtml(title, list) {
  const max = Math.max(...list.map((k) => k.rate), 0);
  return `<section class="card"><h3 class="sec-title">${title}</h3>${list.map((k) => `<div class="rs-kind"><div class="row between"><span>${esc(k.name)}</span><b>${rate(k.rate)} đơn/bài</b></div>
    <div class="rs-rail"><i style="width:${max ? Math.round((k.rate / max) * 100) : 0}%"></i></div><div class="muted small">${k.posts} bài · ${k.orders} đơn · lãi ${money(k.profit)}</div></div>`).join('')}</section>`;
}

export function resultsHtml(a, stats = {}, all = false) {
  const { sum } = a, typical = typicalEngagement(stats);
  const share = sum.orders ? Math.round((sum.unknown / sum.orders) * 100) : 0;
  const shown = all ? a.posts : a.posts.slice(0, TOP);
  return `<section class="card" aria-label="Kết luận"><h3 class="sec-title">Kết luận</h3><ul class="rs-list">${conclusions(a).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>
    <section class="tiles" aria-label="Tổng"><div class="tile"><b>${sum.fromPosts}</b><span>Đơn từ bài đăng</span></div><div class="tile"><b>${sum.other}</b><span>Đơn không từ bài</span></div><div class="tile${sum.unknown ? ' hot' : ''}"><b>${sum.unknown}</b><span>Chưa ghi nguồn</span></div></section>
    ${a.unlinked.length ? `<details class="card"><summary><b>${a.unlinked.length} đơn chưa ghi khách đến từ bài nào</b>${share ? ` <span class="muted small">(${share}% đơn đã nhận cọc)</span>` : ''}</summary><p class="small muted">Mở đơn, chọn bài ở mục "Khách đến từ bài nào". Ghi càng đủ thì bảng xếp hạng càng đúng.</p><div class="row">${a.unlinked.slice(0, 30).map((o) => `<a class="btn btn-link" href="#/don/${encodeURIComponent(o.id)}">${esc(o.code)}</a>`).join('')}</div></details>` : ''}
    <h2 class="section">Từng bài</h2>
    <div class="stack">${shown.map((p) => postHtml(p, stats[p.id], typical)).join('') || '<p class="empty card">Kỳ này chưa có bài nào đã đăng.</p>'}</div>
    ${a.posts.length > shown.length ? `<button type="button" class="btn btn-ghost" data-rs="all">Xem tất cả ${a.posts.length} bài</button>` : ''}
    <h2 class="section">Món nào bán được</h2>
    <section class="card">${a.products.slice(0, 15).map((g) => `<div class="rs-kind"><div class="row between"><span>${esc(g.name)}</span><b>${g.qty} cái</b></div><div class="muted small">${g.orders} đơn, ${g.fromPosts} đơn từ bài đăng · doanh thu ${money(g.revenue)} · lãi ${money(g.profit)}${g.linked ? '' : ' · chưa gắn với Kho đồ'}</div></div>`).join('') || '<p class="muted small">Chưa có món nào bán được trong kỳ này.</p>'}</section>
    ${a.kinds.lines.length ? `<h2 class="section">Kiểu bài nào ra đơn</h2><div class="stack">${kindHtml('Theo tuyến đồ', a.kinds.lines)}${kindHtml('Theo kênh', a.kinds.channels)}${kindHtml('Theo giờ đăng', a.kinds.slots)}</div><p class="small muted">Chỉ so các bài đăng trong kỳ. Phần theo kênh chỉ tính đơn có ghi rõ kênh.</p>` : ''}
    <p class="small muted">Doanh thu và lãi chỉ tính đơn đã nhận cọc hoặc hoàn tất, theo ngày đặt. Đơn hủy không tính.</p>`;
}

export async function mountResults(host, api, workspaceId, errText) {
  const list = ranges();
  let index = 0, seq = 0, all = false, last = null, stats = {};
  host.innerHTML = `<a class="btn btn-ghost back" href="#/hom-nay">‹ Hôm nay</a><h2 class="section">Hiệu quả bài đăng</h2>
    <div class="pills" role="group" aria-label="Chọn kỳ">${list.map(([name], i) => `<button type="button" class="pill" data-rs-range="${i}" aria-pressed="${i === 0}">${name}</button>`).join('')}</div><p class="small muted" data-rs-note role="status"></p><div class="stack" data-rs-body></div>`;
  const body = host.querySelector('[data-rs-body]'), note = host.querySelector('[data-rs-note]');
  const draw = () => { body.innerHTML = resultsHtml(last, stats, all); };
  async function load() {
    const mine = ++seq, [, from, to] = list[index];
    body.innerHTML = '<p class="empty">Đang tải...</p>'; note.textContent = '';
    try {
      const raw = await api.postResults(workspaceId, from, to);
      if (mine !== seq || !host.isConnected) return;
      last = analyse(raw, { from }); stats = {}; draw();
    } catch (e) {
      if (mine !== seq || !host.isConnected) return;
      body.innerHTML = `<div class="card"><p class="err">${esc(errText(e))}</p><button type="button" class="btn btn-primary" data-rs="retry">Thử lại</button></div>`;
      return;
    }
    // Only posts CODI published itself have an id at Meta. The orders above never wait for this.
    const ids = last.posts.filter((p) => p.links?.FB || p.links?.IG).slice(0, 30).map((p) => p.id);
    if (!ids.length) { if (last.posts.length) note.textContent = 'Chưa có lượt thích, bình luận: chỉ đọc được từ bài do CODI tự đăng lên Facebook hoặc Instagram.'; return; }
    note.textContent = 'Đang đọc lượt thích, bình luận từ Meta...';
    try {
      const got = await api.postStats(workspaceId, ids);
      if (mine !== seq || !host.isConnected) return;
      stats = got; draw();
      note.textContent = ids.some((id) => engagement(got[id])) ? '' : 'Meta chưa trả về lượt thích, bình luận.';
    } catch (e) { if (mine === seq && host.isConnected) note.textContent = errText(e); }
  }
  host.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.rsRange) {
      index = Number(b.dataset.rsRange); all = false;
      host.querySelectorAll('[data-rs-range]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      load();
    } else if (b?.dataset.rs === 'all') { all = true; draw(); } else if (b?.dataset.rs === 'retry') load();
  });
  await load();
}
