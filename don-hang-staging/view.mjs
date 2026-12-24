// Pure view helpers for the owner app (no DOM, no network). Every dynamic value that ends up in an
// HTML string goes through esc(): customer names, codes, notes and shop names are user/customer input.

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export const STATUS_LABELS = { pending: 'Chờ cọc', deposited: 'Đã cọc', completed: 'Hoàn tất', cancelled: 'Đã hủy' };
export const STATUS_CHIPS = [
  { status: null, label: 'Tất cả' },
  { status: 'pending', label: 'Chờ cọc' },
  { status: 'deposited', label: 'Đã cọc' },
  { status: 'completed', label: 'Hoàn tất' },
  { status: 'cancelled', label: 'Đã hủy' },
];
export const statusLabel = (s) => STATUS_LABELS[s] ?? String(s ?? '');

// Steps 1-4 reuse the wording of the old app (index.html TRACKING_STEPS); 0 is "order just closed".
export const STEP_LABELS = ['Đã chốt', 'Đã xác nhận', 'Đang chuẩn bị / Đặt hàng', 'Đang giao / Vận chuyển', 'Đã sẵn sàng / Về kho'];
export const stepLabel = (n) => STEP_LABELS[Number.isInteger(n) && n >= 0 && n <= 4 ? n : 0];

export const ACTION_LABELS = {
  created: 'tạo đơn', edited: 'sửa đơn', deposit_confirmed: 'xác nhận cọc', step_changed: 'đổi bước',
  settlement_confirmed: 'xác nhận tất toán', completed: 'hoàn tất', cancelled: 'hủy đơn',
  link_rotated: 'đổi link khách', report_dismissed: 'bỏ báo chuyển khoản', source_set: 'ghi nguồn đơn', deposit_pct_chosen: 'khách chọn mức cọc',
};
export const actionLabel = (code) => ACTION_LABELS[code] ?? 'cập nhật';

export function formatVnd(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return '0đ';
  const s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0 ? '-' : ''}${s}đ`;
}

const p2 = (n) => String(n).padStart(2, '0');
/** HH:mm when on the same local day as `now`, otherwise dd/MM. */
export function formatWhen(iso, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return same ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : `${p2(d.getDate())}/${p2(d.getMonth() + 1)}`;
}

export function activityLine(a, now = new Date()) {
  if (!a) return '';
  return `${a.actor_label || 'Ai đó'} ${actionLabel(a.action)} ${formatWhen(a.at, now)}`.trim();
}

/** "1.230.001", " 750 000đ " -> number; blank or no digits -> NaN. */
export function parseMoneyInput(s) {
  const t = String(s ?? '').trim();
  if (t.includes(',')) return NaN; // vi-VN decimal comma: whole dong only, never silently x100
  const d = t.replace(/\D/g, '');
  return d ? Number(d) : NaN;
}

/** vi-VN rate: "." thousands, "," decimal. "25.400" -> 25400, "0,15" -> 0.15; malformed or <= 0 -> null. */
export function parseRateInput(s) {
  const t = String(s ?? '').replace(/\s+/g, '');
  if (!/^\d{1,3}(\.\d{3})+(,\d+)?$|^\d+(,\d+)?$/.test(t)) return null;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "2026-12-25" -> "25/12" (no Date object: a date-only string must not shift with the time zone). */
export function formatDueShort(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''));
  return m ? `${m[3]}/${m[2]}` : '';
}

/** Whole days from `today` to `due` (both YYYY-MM-DD, positive = still to come); null when either is missing. */
export function daysBetween(today, due) {
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(today ?? '')), d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(due ?? ''));
  if (!t || !d) return null;
  return Math.round((Date.UTC(+d[1], +d[2] - 1, +d[3]) - Date.UTC(+t[1], +t[2] - 1, +t[3])) / 86400000);
}

/** Today in Vietnam as YYYY-MM-DD, whatever the device time zone is. */
export function todayVn(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

/**
 * Deadline line of an order card. Only open orders that have not reached the warehouse get one:
 * { text, tone: 'late' | 'soon' | 'ok' | 'none' } or null when nothing should be shown.
 */
export function deadlineInfo(o, today = todayVn()) {
  if (!o || (o.status !== 'pending' && o.status !== 'deposited') || (o.tracking_step ?? 0) >= 4) return null;
  if (!o.due_date) return { text: 'Chưa đặt hạn', tone: 'none' };
  const left = daysBetween(today, o.due_date);
  if (left === null) return null;
  const when = formatDueShort(o.due_date);
  if (left < 0) return { text: `Dự kiến ${when} · trễ ${-left} ngày`, tone: 'late' };
  if (left === 0) return { text: `Dự kiến ${when} · đến hạn hôm nay`, tone: 'soon' };
  return { text: `Dự kiến ${when} · còn ${left} ngày`, tone: left <= 2 ? 'soon' : 'ok' };
}

/** One row of the home "Cần check" list (data from the orders_to_check RPC). */
export function checkRowHtml(it) {
  const late = it.state === 'overdue';
  const text = late ? `Trễ ${it.days_late} ngày (hạn ${formatDueShort(it.due_date)})`
    : it.days_left === 0 ? `Đến hạn hôm nay (${formatDueShort(it.due_date)})` : `Còn ${it.days_left} ngày (hạn ${formatDueShort(it.due_date)})`;
  return `<a class="card order-card check-${late ? 'late' : 'soon'}" href="#/don/${esc(it.id)}">
  <div class="row between"><strong class="code">${esc(it.order_code)}</strong><span class="badge badge-${esc(it.status)}">${esc(statusLabel(it.status))}</span></div>
  <div class="row between"><span class="name">${esc(it.customer_name || 'Khách chưa đặt tên')}</span><span class="due due-${late ? 'late' : 'soon'}">${esc(text)}</span></div>
  <div class="step"><span>${esc(stepLabel(it.tracking_step))}</span></div>
</a>`;
}

export function orderCardHtml(o, now = new Date()) {
  const act = activityLine(o.last_activity, now);
  const dl = deadlineInfo(o, todayVn(now));
  const step = Number.isInteger(o.tracking_step) ? o.tracking_step : 0;
  return `<a class="card order-card" href="#/don/${esc(o.id)}">
  <div class="row between"><strong class="code">${esc(o.order_code)}</strong><span class="badge badge-${esc(o.status)}">${esc(statusLabel(o.status))}</span></div>
  <div class="row between"><span class="name">${esc(o.customer_name || 'Khách chưa đặt tên')}</span><span class="money">${esc(formatVnd(o.sale_price))}</span></div>
  <div class="step"><span class="dots" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</span><span>${esc(stepLabel(step))}</span></div>
  ${dl ? `<div class="due due-${dl.tone}">${esc(dl.text)}</div>` : ''}
  ${act ? `<div class="muted small">${esc(act)}</div>` : ''}
</a>`;
}

export function reportCardHtml(r) {
  const o = r.order || {};
  const kind = r.kind === 'settlement' ? 'Tất toán' : 'Cọc';
  return `<article class="card report" data-report="${esc(r.id)}">
  <div class="row between"><strong class="name">${esc(o.customer_name || 'Khách chưa đặt tên')}</strong><span class="money">${esc(formatVnd(r.amount))}</span></div>
  <div class="muted small">${esc(o.order_code)} · ${esc(kind)}</div>
  <div class="row gap"><button type="button" class="btn btn-primary grow" data-act="received" data-report="${esc(r.id)}">Đã nhận tiền</button>
  <button type="button" class="btn btn-ghost grow" data-act="not-seen" data-report="${esc(r.id)}">Chưa thấy</button></div>
</article>`;
}

/** Message the owner copies to ask the customer for the missing amount. Plain text (never rendered as HTML). */
export function shortfallMessage({ kind, shortBy, orderCode, customerName }) {
  const hello = customerName ? `Chào ${customerName}, ` : 'Chào bạn, ';
  const what = kind === 'settlement' ? 'khoản tất toán' : 'khoản cọc';
  return `${hello}shop đã nhận được tiền cho đơn ${orderCode} nhưng ${what} còn thiếu ${formatVnd(shortBy)}. `
    + `Bạn chuyển thêm ${formatVnd(shortBy)} giúp shop nhé, cảm ơn bạn!`;
}

/** Inverse of parseRateInput: vi-VN decimal comma, no grouping ("0,15", "3650,5", "3650"). */
export function formatRateInput(v) {
  return Number(v).toLocaleString('vi-VN', { useGrouping: false, maximumFractionDigits: 6 });
}
