// Customer order page logic (Task 10). DOM is built only with createElement/textContent; no innerHTML anywhere.
// The token lives in the URL fragment ("#<token>"): browsers never send the fragment to a server or in Referer,
// and this code never logs it or writes it into the DOM. It also stays in memory so a retry needs no re-read.
import { BANK_BINS, depositFor, MIN_DEPOSIT_PCT } from '../shared/money.mjs';

export const NOT_FOUND_MESSAGE = 'Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.';
const OFFLINE_MESSAGE = 'Không kết nối được. Kiểm tra mạng rồi thử lại.';
const GENERIC_MESSAGE = 'Có lỗi xảy ra, vui lòng thử lại.';
export const STEP_LABELS = ['Đã chốt đơn', 'Đã xác nhận', 'Đang chuẩn bị / Đặt hàng', 'Đang giao / Vận chuyển', 'Đã sẵn sàng / Về kho'];
const LEG_LABELS = { cn: 'Nội địa Trung', intl: 'Quốc tế về Việt Nam', vn: 'Giao cho khách' };
const PCT_CHOICES = [10, 30, 50, 70, 100];

export function tokenFromHash(hash) {
  if (typeof hash !== 'string') return null;
  const t = hash.replace(/^#/, '').trim();
  return t === '' ? null : t;
}

export function formatVnd(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';
}

// Reads the EMV TLV the Edge Function built, so bank, account and amount shown always equal what the QR encodes.
function tlv(s) {
  const out = {};
  let i = 0;
  while (i + 4 <= s.length) {
    const len = parseInt(s.slice(i + 2, i + 4), 10);
    if (!Number.isInteger(len) || i + 4 + len > s.length) return null;
    out[s.slice(i, i + 2)] = s.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}
export function parseVietQr(payload) {
  if (typeof payload !== 'string' || !payload) return null;
  const top = tlv(payload);
  const m = top && top['38'] ? tlv(top['38']) : null;
  const c = m && m['01'] ? tlv(m['01']) : null;
  if (!c || !c['00'] || !c['01']) return null;
  return { bin: c['00'], account: c['01'], amount: Number(top['54'] || 0) };
}
const bankName = (bin) => Object.keys(BANK_BINS).find((k) => BANK_BINS[k] === bin) || null;

// ---------------------------------------------------------------- DOM helpers
function mk(doc, tag, attrs, ...kids) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : String(v));
  for (const k of kids) if (k !== null && k !== undefined) el.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
  return el;
}
const str = (v) => (v == null ? '' : String(v));
const safeImg = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);

async function copyText(text, clipboard, doc) {
  try {
    if (clipboard && clipboard.writeText) { await clipboard.writeText(text); return true; }
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = mk(doc, 'textarea', { readonly: true, 'aria-hidden': 'true', style: 'position:fixed;opacity:0;left:-1000px' });
    ta.value = text;
    doc.body.appendChild(ta);
    ta.select();
    const ok = typeof doc.execCommand === 'function' && doc.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch { return false; }
}

function copyBtn(doc, opts, value, label, visible = 'Sao chép') {
  const b = mk(doc, 'button', { type: 'button', class: 'btn btn-ghost copy', 'aria-label': label }, visible);
  b.addEventListener('click', async () => {
    const ok = await copyText(value, opts.clipboard, doc);
    b.textContent = ok ? 'Đã sao chép' : 'Không sao chép được';
    const live = doc.querySelector('.copy-live');
    if (live) live.textContent = ok ? 'Đã sao chép' : 'Không sao chép được';
    const t = setTimeout(() => { b.textContent = visible; }, 1800);
    if (t && t.unref) t.unref();
  });
  return b;
}

const row = (doc, label, value, cls) => mk(doc, 'div', { class: 'row' + (cls ? ' ' + cls : '') }, mk(doc, 'span', {}, label), mk(doc, 'b', { class: 'money' }, value));

// ---------------------------------------------------------------- render
export function render(view, root, opts = {}) {
  const doc = root.ownerDocument;
  while (root.firstChild) root.removeChild(root.firstChild);

  // 404 / invalid link: only the server's Vietnamese message, nothing else.
  if (!view || typeof view.orderCode !== 'string') {
    const msg = view && typeof view.message === 'string' && view.message ? view.message : NOT_FOUND_MESSAGE;
    root.appendChild(mk(doc, 'section', { class: 'notice', role: 'alert' }, mk(doc, 'p', {}, msg)));
    return;
  }

  const open = view.status === 'pending' || view.status === 'deposited';
  const total = Number(view.total) || 0;
  const paidDep = Number(view.paid?.deposit) || 0;
  const paidSet = Number(view.paid?.settlement) || 0;
  const hasShip = view.vnShip !== null && view.vnShip !== undefined;
  const remaining = Math.max(0, total + (hasShip ? Number(view.vnShip) || 0 : 0) - paidDep - paidSet);
  const step = Math.min(4, Math.max(0, Number(view.step) || 0));
  const busy = opts.busy || null;
  const wrap = mk(doc, 'article', { class: 'wrap' });
  wrap.appendChild(mk(doc, 'p', { class: 'sr copy-live', 'aria-live': 'polite' }));

  wrap.appendChild(mk(doc, 'header', { class: 'head' },
    mk(doc, 'p', { class: 'shop' }, str(view.shopName)),
    mk(doc, 'h1', {}, 'Đơn ' + str(view.orderCode)),
    mk(doc, 'p', { class: 'hello' }, 'Chào ' + str(view.customerName))));

  // live region for in-page feedback (server messages on 409 etc.)
  if (opts.error) wrap.appendChild(mk(doc, 'p', { class: 'inline-error', role: 'alert', tabindex: '-1' }, str(opts.error)));

  if (view.status === 'cancelled') wrap.appendChild(mk(doc, 'p', { class: 'banner banner-bad', role: 'status' }, 'Đơn đã hủy'));
  if (view.status === 'completed') wrap.appendChild(mk(doc, 'p', { class: 'banner banner-ok', role: 'status' }, 'Đơn đã hoàn tất. Cảm ơn bạn!'));

  // timeline
  if (view.status !== 'cancelled') {
    const ol = mk(doc, 'ol', { class: 'timeline', 'aria-label': 'Tiến độ đơn hàng' });
    STEP_LABELS.forEach((label, i) => {
      const state = i < step ? 'done' : i === step ? 'current' : 'todo';
      const li = mk(doc, 'li', { 'data-state': state, 'aria-current': state === 'current' ? 'step' : undefined },
        mk(doc, 'span', { class: 'dot', 'aria-hidden': 'true' }), mk(doc, 'span', { class: 'lbl' }, label),
        mk(doc, 'span', { class: 'sr' }, state === 'done' ? ' (đã xong)' : state === 'current' ? ' (hiện tại)' : ' (chưa tới)'));
      ol.appendChild(li);
    });
    wrap.appendChild(mk(doc, 'section', { class: 'card' }, mk(doc, 'h2', {}, 'Tiến độ'), ol));
  }

  // tracking codes
  const tracking = Array.isArray(view.tracking) ? view.tracking : [];
  if (tracking.length) {
    const sec = mk(doc, 'section', { class: 'card' }, mk(doc, 'h2', {}, 'Mã vận đơn'));
    for (const t of tracking) {
      const code = str(t.code);
      sec.appendChild(mk(doc, 'div', { class: 'track' },
        mk(doc, 'div', { class: 'track-main' },
          mk(doc, 'span', { class: 'leg' }, (LEG_LABELS[t.leg] || str(t.leg)) + (t.carrier ? ' · ' + str(t.carrier) : '')),
          mk(doc, 'code', {}, code)),
        copyBtn(doc, opts, code, 'Sao chép mã vận đơn ' + code)));
    }
    wrap.appendChild(sec);
  }

  // items
  const items = Array.isArray(view.items) ? view.items : [];
  const itemsSec = mk(doc, 'section', { class: 'card' }, mk(doc, 'h2', {}, 'Món hàng'));
  for (const it of items) {
    const src = safeImg(it.imageUrl);
    itemsSec.appendChild(mk(doc, 'div', { class: 'item' },
      src ? mk(doc, 'img', { class: 'thumb', src, alt: str(it.name), loading: 'lazy', width: 56, height: 56 }) : mk(doc, 'div', { class: 'thumb ph', 'aria-hidden': 'true' }),
      mk(doc, 'div', { class: 'item-main' },
        mk(doc, 'b', { class: 'item-name' }, str(it.name)),
        it.variant ? mk(doc, 'span', { class: 'muted' }, str(it.variant)) : null,
        mk(doc, 'span', { class: 'muted' }, 'Số lượng: ' + (Number(it.qty) || 0))),
      mk(doc, 'b', { class: 'money' }, formatVnd(it.subtotalVnd))));
  }
  const sums = mk(doc, 'div', { class: 'sums' }, row(doc, 'Tổng đơn', formatVnd(total)));
  if (hasShip) sums.appendChild(row(doc, 'Phí ship', formatVnd(view.vnShip)));
  if (paidDep > 0) sums.appendChild(row(doc, 'Đã cọc', formatVnd(paidDep)));
  if (paidSet > 0) sums.appendChild(row(doc, 'Đã tất toán', formatVnd(paidSet)));
  if (view.status !== 'cancelled') sums.appendChild(row(doc, 'Còn lại', formatVnd(remaining), 'strong'));
  itemsSec.appendChild(sums);
  wrap.appendChild(itemsSec);

  // payment
  if (open) {
    const kind = view.dueKind;
    const due = Number(view.due) || 0;
    if (kind && due > 0) {
      const pay = mk(doc, 'section', { class: 'card pay' });
      if (kind === 'deposit' && paidDep === 0) {
        pay.appendChild(mk(doc, 'h2', { id: 'h-dep' }, 'Bạn muốn cọc bao nhiêu?'));
        const grp = mk(doc, 'div', { class: 'pct-group', role: 'group', 'aria-labelledby': 'h-dep' });
        for (const pct of PCT_CHOICES) {
          const b = mk(doc, 'button', { type: 'button', class: 'pct', 'data-pct': pct, 'aria-pressed': Number(view.depositPct) === pct ? 'true' : 'false' },
            mk(doc, 'span', { class: 'pct-l' }, pct === 100 ? 'Trả hết' : pct + '%'),
            mk(doc, 'span', { class: 'pct-a' }, formatVnd(depositFor(total, pct))));
          if (view.reportOpen || busy) b.disabled = true;
          b.addEventListener('click', () => opts.onChoose && opts.onChoose(pct));
          grp.appendChild(b);
        }
        pay.appendChild(grp);
        pay.appendChild(mk(doc, 'p', { class: 'muted small' }, view.reportOpen
          ? 'Bạn đã báo chuyển khoản, nhờ shop xác nhận trước khi đổi mức cọc.'
          : `Tối thiểu ${MIN_DEPOSIT_PCT}% tổng đơn. Số tiền được làm tròn lên đồng gần nhất.`));
      } else {
        pay.appendChild(mk(doc, 'h2', {}, kind === 'deposit' ? 'Chuyển khoản tiền cọc' : 'Thanh toán phần còn lại'));
      }

      pay.appendChild(mk(doc, 'div', { class: 'due' },
        mk(doc, 'span', { class: 'muted' }, kind === 'deposit' ? 'Số tiền cọc' : 'Số tiền cần chuyển'),
        mk(doc, 'b', { class: 'due-amt' }, formatVnd(due)),
        copyBtn(doc, opts, String(Math.round(due)), 'Sao chép số tiền')));

      if (view.qr && view.qr.payload) {
        const info = parseVietQr(view.qr.payload);
        const holder = mk(doc, 'div', { class: 'qr-wrap' });
        const img = mk(doc, 'img', { class: 'qr', alt: 'Mã QR chuyển khoản ' + formatVnd(due) + ' cho đơn ' + str(view.orderCode), width: 240, height: 240 });
        holder.appendChild(img);
        pay.appendChild(holder);
        const fallback = () => {
          if (img.parentNode) {
            holder.replaceChild(mk(doc, 'p', { class: 'muted qr-fallback' }, info
              ? 'Không tạo được mã QR. Hãy chuyển khoản theo thông tin bên dưới.'
              : 'Không tạo được mã QR. Vui lòng nhắn shop để nhận thông tin chuyển khoản.'), img);
          }
        };
        Promise.resolve().then(() => (opts.qrToDataUrl ? opts.qrToDataUrl(view.qr.payload) : Promise.reject(new Error('no qr'))))
          .then((url) => { if (typeof url === 'string' && url.startsWith('data:image/')) img.setAttribute('src', url); else fallback(); }, fallback);

        const bank = mk(doc, 'div', { class: 'bank' });
        if (info) {
          bank.appendChild(mk(doc, 'div', { class: 'kv' }, mk(doc, 'span', { class: 'muted' }, 'Ngân hàng'), mk(doc, 'b', {}, bankName(info.bin) || 'Mã ngân hàng ' + info.bin)));
          bank.appendChild(mk(doc, 'div', { class: 'kv' }, mk(doc, 'span', { class: 'muted' }, 'Số tài khoản'), mk(doc, 'b', { class: 'mono' }, info.account), copyBtn(doc, opts, info.account, 'Sao chép số tài khoản')));
        }
        bank.appendChild(mk(doc, 'div', { class: 'kv' }, mk(doc, 'span', { class: 'muted' }, 'Nội dung'), mk(doc, 'b', { class: 'mono' }, str(view.qr.note)), copyBtn(doc, opts, str(view.qr.note), 'Sao chép nội dung chuyển khoản')));
        pay.appendChild(bank);
        pay.appendChild(mk(doc, 'p', { class: 'muted small' }, 'Quét mã bằng app ngân hàng. Giữ nguyên nội dung chuyển khoản để shop nhận ra đơn.'));

        if (view.reportOpen) {
          pay.appendChild(mk(doc, 'p', { class: 'muted small', tabindex: '-1', 'data-report-done': true }, 'Shop sẽ xác nhận khi nhận được tiền.'));
          const done = mk(doc, 'button', { type: 'button', class: 'btn btn-primary' }, 'Đã báo shop, chờ shop xác nhận');
          done.disabled = true;
          pay.appendChild(done);
        } else {
          const rb = mk(doc, 'button', { type: 'button', class: 'btn btn-primary' }, busy === 'report' ? 'Đang gửi…' : 'Tôi đã chuyển khoản');
          if (busy) rb.disabled = true;
          rb.addEventListener('click', () => { if (!rb.disabled) opts.onReport && opts.onReport(); });
          pay.appendChild(rb);
        }
      } else {
        pay.appendChild(mk(doc, 'p', { class: 'banner banner-warn' }, 'Shop chưa cập nhật thông tin chuyển khoản. Vui lòng nhắn shop để nhận số tài khoản.'));
      }
      wrap.appendChild(pay);
    } else if (paidDep > 0 && paidSet === 0 && !hasShip) {
      wrap.appendChild(mk(doc, 'section', { class: 'card' }, mk(doc, 'h2', {}, 'Phần còn lại'),
        mk(doc, 'p', { class: 'muted' }, 'Shop sẽ báo phí ship và mã QR thanh toán khi hàng về kho.')));
    }
  }

  if (view.policy) wrap.appendChild(mk(doc, 'section', { class: 'card policy' }, mk(doc, 'h2', {}, 'Chính sách cọc'), mk(doc, 'p', { class: 'muted' }, str(view.policy))));

  root.appendChild(wrap);
  if (opts.focus) { const el = root.querySelector(opts.focus); if (el && el.focus) el.focus(); }
}

// ---------------------------------------------------------------- network + controller
async function callOrderLink(fetchImpl, baseUrl, token, action, extra) {
  try {
    const res = await fetchImpl(baseUrl.replace(/\/$/, '') + '/functions/v1/order-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, token, ...extra }),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export function defaultQr(win) {
  return (payload) => {
    if (!win.QRCode || !win.QRCode.toDataURL) return Promise.reject(new Error('no qr lib'));
    return win.QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 480, color: { dark: '#0f172a', light: '#ffffff' } });
  };
}

export function createApp({ win, root, fetchImpl, baseUrl, qrToDataUrl, clipboard }) {
  const doFetch = fetchImpl || ((...a) => win.fetch(...a));
  const qr = qrToDataUrl || defaultQr(win);
  const clip = clipboard || (win.navigator && win.navigator.clipboard) || null;
  let token = null;       // in-memory copy of the fragment token
  let view = null;
  let busy = null;
  let error = '';
  let gen = 0;            // bumped on every load and token change; responses from older generations are dropped
  const call = (tk, action, extra) => callOrderLink(doFetch, baseUrl, tk, action, extra);
  const message = (r, fallback) => (r.body && typeof r.body.message === 'string' && r.body.message.length < 300 ? r.body.message : fallback);
  const okView = (r) => r.status === 200 && r.body && typeof r.body.orderCode === 'string';

  function paint(focus) {
    render(view, root, { onChoose: chooseDeposit, onReport: reportTransfer, qrToDataUrl: qr, clipboard: clip, busy, error, focus });
  }
  function showNotice(msg) { view = null; render({ message: msg }, root, {}); }
  function showLoading() {
    const doc = root.ownerDocument;
    while (root.firstChild) root.removeChild(root.firstChild);
    root.appendChild(mk(doc, 'p', { class: 'loading', role: 'status' }, 'Đang tải đơn hàng…'));
  }
  function showRetry(msg) {
    view = null;
    const doc = root.ownerDocument;
    while (root.firstChild) root.removeChild(root.firstChild);
    const b = mk(doc, 'button', { type: 'button', class: 'btn btn-primary' }, 'Thử lại');
    b.addEventListener('click', () => load());
    root.appendChild(mk(doc, 'section', { class: 'notice', role: 'alert' }, mk(doc, 'p', {}, msg), b));
  }

  // Reads the fragment token. A different token resets all state; the URL is left alone.
  function takeToken() {
    const t = tokenFromHash(win.location.hash);
    if (t && t !== token) { token = t; view = null; busy = null; error = ''; gen++; showLoading(); }
    return t;
  }

  async function load() {
    takeToken();
    if (!token) { gen++; showNotice(NOT_FOUND_MESSAGE); return; }
    const my = ++gen;
    const tk = token;
    error = '';
    const r = await call(tk, 'view');
    if (my !== gen) return;
    if (okView(r)) { view = r.body; paint(); return; }
    if (r.status === 404) { showNotice(message(r, NOT_FOUND_MESSAGE)); return; }
    showRetry(r.status === 0 ? OFFLINE_MESSAGE : GENERIC_MESSAGE);
  }

  async function act(name, action, extra, focus) {
    if (busy || !token || !view) return;
    const my = gen;
    const tk = token;
    busy = name; error = ''; paint(focus);
    const r = await call(tk, action, extra);
    if (my !== gen) return;
    busy = null;
    if (okView(r)) {
      view = r.body;
      paint(name === 'report' ? '[data-report-done]' : focus);
      return;
    }
    if (r.status === 404) { showNotice(message(r, NOT_FOUND_MESSAGE)); return; }
    error = r.status === 0 ? OFFLINE_MESSAGE : message(r, GENERIC_MESSAGE);
    paint('[role="alert"]');
    if (r.status === 409) {
      // The page may be out of date (shop confirmed, order closed): refresh quietly and keep the message.
      const g = ++gen;
      const r2 = await call(tk, 'view');
      if (g !== gen) return;
      if (okView(r2)) { view = r2.body; paint('[role="alert"]'); }
      else if (r2.status === 404) showNotice(message(r2, NOT_FOUND_MESSAGE));
    }
  }

  async function chooseDeposit(pct) {
    if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < MIN_DEPOSIT_PCT || pct > 100) throw new RangeError('DEPOSIT_PCT');
    if (!view || view.reportOpen || Number(view.depositPct) === pct) return;
    return act('choose', 'choose_deposit', { pct }, `[data-pct="${pct}"]`);
  }

  async function reportTransfer() {
    if (!view || view.reportOpen || !view.dueKind) return;
    return act('report', 'report_transfer', {}, null);
  }

  function start() {
    win.addEventListener('hashchange', () => {
      const t = tokenFromHash(win.location.hash);
      if (t && t !== token) load();
    });
    win.addEventListener('online', () => { if (!view && token) load(); });
    return load();
  }

  return { load, start, chooseDeposit, reportTransfer };
}
