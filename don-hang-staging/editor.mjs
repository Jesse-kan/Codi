// Pure logic of the order editor (no DOM, no network): totals, validation, payload and message builders.
// The form keeps raw input strings so partially typed values survive re-renders.
import { itemSubtotalVnd, minDeposit, depositFor } from '../shared/money.mjs';
import { actionLabel, formatWhen, stepLabel, parseRateInput, formatRateInput } from './view.mjs';

export const LEGS = [
  { leg: 'cn', label: 'Trung Quốc' },
  { leg: 'intl', label: 'Quốc tế' },
  { leg: 'vn', label: 'Nội địa VN' },
];
export const legLabel = (leg) => LEGS.find((l) => l.leg === leg)?.label ?? String(leg ?? '');

const str = (v) => (v == null ? '' : String(v));
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

/** Next "CD-nnn" after the highest existing one (same rule as the old app). */
export function nextOrderCode(codes) {
  let max = 0;
  for (const c of codes ?? []) {
    const m = String(c ?? '').match(/CD-(\d+)/i);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return 'CD-' + String(max + 1).padStart(3, '0');
}

/** "CD-004" -> "CD-005" (used to retry after DUPLICATE_ORDER_CODE); null when the code is not CD-<n>. */
export function bumpOrderCode(code) {
  const m = String(code ?? '').match(/CD-(\d+)/i);
  return m ? 'CD-' + String(parseInt(m[1], 10) + 1).padStart(3, '0') : null;
}

export const emptyItem = () => ({ name: '', variant: '', qty: '1', unitPrice: '', shipFee: '0', feeType: 'vnd', feeVal: '0', imagePath: null });

export function newOrderForm({ code = '', defaultPct = 50, policy = '', currency = 'CNY', rate = '' } = {}) {
  return {
    orderCode: code, customerName: '', customerPhone: '', eta: '', notes: '', policy: str(policy),
    currency, rate: str(rate), depositPct: String(defaultPct ?? 50), items: [emptyItem()], tracking: [],
  };
}

export function orderToForm(o) {
  return {
    orderCode: str(o.order_code), customerName: str(o.customer_name), customerPhone: str(o.customer_phone),
    eta: str(o.eta), notes: str(o.notes), policy: str(o.policy), currency: o.currency || 'VND',
    rate: o.exchange_rate > 0 ? formatRateInput(o.exchange_rate) : '', depositPct: String(o.deposit_pct ?? 50),
    items: (o.items ?? []).map((i) => ({
      name: str(i.name), variant: str(i.variant), qty: str(i.qty ?? 1), unitPrice: str(i.unit_price), shipFee: str(i.ship_fee ?? 0),
      feeType: i.fee_type === 'pct' ? 'pct' : 'vnd', feeVal: str(i.fee_val ?? 0), imagePath: i.image_path ?? null,
    })),
    tracking: (o.tracking ?? []).map((t) => ({ leg: t.leg, code: str(t.code), carrier: str(t.carrier), note: t.note ?? null })),
  };
}

/** Effective rate of a form: 1 for VND, else the parsed vi-VN input (null if invalid). */
export function formRate(f) {
  return f.currency === 'VND' ? 1 : parseRateInput(f.rate);
}

export function computeTotals(items, rate) {
  const r = Number(rate) > 0 ? Number(rate) : 0;
  const rows = (items ?? []).map((it) => itemSubtotalVnd(it, r));
  return {
    items: rows,
    salePrice: rows.reduce((s, x) => s + x.subtotalVnd, 0),
    profit: rows.reduce((s, x) => s + x.profitVnd, 0),
  };
}

export function depositSummary(salePrice, pct) {
  const p = Math.min(100, Math.max(50, Math.round(Number(pct)) || 50));
  const min = minDeposit(salePrice);
  const amount = depositFor(salePrice, p);
  return { min, amount, remaining: salePrice - amount };
}

/** First problem as a Vietnamese sentence, or null when the form can be saved. */
export function validateForm(f, { moneyLocked = false, rateLocked = false } = {}) {
  if (!str(f.orderCode).trim()) return 'Nhập mã đơn.';
  if (!moneyLocked) {
    const rate = formRate(f);
    if (!rateLocked && !(rate > 0)) return 'Nhập tỷ giá hợp lệ (ví dụ 3.650 hoặc 0,15).';
    const pct = Number(f.depositPct);
    if (!Number.isInteger(pct) || pct < 50) return 'Mức cọc tối thiểu là 50%.';
    if (pct > 100) return 'Mức cọc tối đa là 100%.';
    if (!f.items?.length) return 'Thêm ít nhất một món.';
    for (const [i, it] of f.items.entries()) {
      if (!(parseInt(it.qty, 10) >= 1)) return `Món #${i + 1}: số lượng phải từ 1 trở lên.`;
      if ([it.unitPrice, it.shipFee, it.feeVal].some((v) => num(v) < 0)) return `Món #${i + 1}: số tiền không được âm.`;
    }
    if (rate > 0 && computeTotals(f.items, rate).salePrice <= 0) return 'Nhập đơn giá lớn hơn 0.';
  }
  for (const t of f.tracking ?? []) {
    if (!str(t.code).trim()) return 'Mỗi dòng vận đơn cần có mã vận đơn (hoặc xóa dòng đó).';
  }
  return null;
}

const nz = (s) => str(s).trim() || null;

/**
 * save_order payload (snake_case). `rateLocked` drops currency/exchange_rate, `moneyLocked` (a payment exists)
 * drops everything the RPC freezes (items, sale_price, profit, deposit_pct), so a lock never trips on a no-op save.
 * vn_ship, status, step and token are never sent from the form.
 */
export function buildOrderPayload(f, { id = null, rateLocked = false, moneyLocked = false } = {}) {
  const rate = formRate(f);
  const t = computeTotals(f.items, rate);
  const p = {
    order_code: str(f.orderCode).trim(), customer_name: nz(f.customerName), customer_phone: nz(f.customerPhone),
    eta: nz(f.eta), notes: nz(f.notes), policy: nz(f.policy),
    tracking: (f.tracking ?? []).filter((x) => str(x.code).trim())
      .map((x) => ({ leg: x.leg, code: str(x.code).trim(), carrier: nz(x.carrier), note: x.note ?? null })),
  };
  if (id) p.id = id;
  if (!rateLocked) { p.currency = f.currency; p.exchange_rate = rate; }
  if (!moneyLocked) {
    p.sale_price = t.salePrice; p.profit = t.profit; p.deposit_pct = Number(f.depositPct);
    p.items = f.items.map((it, i) => ({
      name: str(it.name).trim() || `Sản phẩm #${i + 1}`, variant: nz(it.variant),
      qty: Math.max(1, parseInt(it.qty, 10) || 1), unit_price: Math.max(0, num(it.unitPrice)), ship_fee: Math.max(0, num(it.shipFee)),
      fee_type: it.feeType === 'pct' ? 'pct' : 'vnd', fee_val: Math.max(0, num(it.feeVal)),
      subtotal_vnd: t.items[i].subtotalVnd, image_path: it.imagePath ?? null,
    }));
  }
  return p;
}

/** What the owner may do with an order given its status, payments and vn_ship. */
export function orderActions(o) {
  const payments = o.payments ?? [];
  const has = (k) => payments.some((p) => p.kind === k);
  const paid = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const open = o.status === 'pending' || o.status === 'deposited';
  const shipKnown = o.vn_ship !== null && o.vn_ship !== undefined;
  const total = Number(o.sale_price || 0) + (shipKnown ? Number(o.vn_ship) : 0);
  return {
    readOnly: !open,
    moneyLocked: payments.length > 0,
    canConfirmDeposit: o.status === 'pending' && !has('deposit'),
    canConfirmSettlement: o.status === 'deposited' && has('deposit') && !has('settlement') && shipKnown,
    settlementDue: shipKnown ? Math.max(0, total - paid) : null,
    canComplete: o.status === 'deposited' && shipKnown && paid >= total,
    canCancel: open,
    paid,
  };
}

/** Domestic shipping input: whole dong, 0 allowed, blank/negative/garbage -> null. */
export function parseVnShip(s) {
  const t = str(s).trim();
  if (!/^\d{1,3}(\.\d{3})+$|^\d+$/.test(t)) return null;
  return Number(t.replace(/\./g, ''));
}

/** Tapping the current step steps back one, any other step selects it. */
export const stepAfterTap = (current, tapped) => (tapped === current ? tapped - 1 : tapped);

/** "{actor} {action} {HH:mm | dd/MM}" with from/to for step changes. */
export function historyLine(a, now = new Date()) {
  if (!a) return '';
  let what = actionLabel(a.action);
  if (a.action === 'step_changed' && a.detail && Number.isInteger(a.detail.from) && Number.isInteger(a.detail.to)) {
    what += ` (${stepLabel(a.detail.from)} → ${stepLabel(a.detail.to)})`;
  }
  return `${a.actor_label || 'Ai đó'} ${what} ${formatWhen(a.at, now)}`.trim();
}

const EDITOR_ERRORS = {
  ORDER_LOCKED: 'Đơn đã nhận tiền nên không sửa được giá, món hàng hay mức cọc. Chỉ sửa được thông tin khách, ghi chú và vận đơn.',
  INVALID_STATE: 'Đơn đã hoàn tất hoặc đã hủy nên không thể thay đổi nữa.',
  RATE_LOCKED: 'Tỷ giá đã khóa sau khi nhận tiền, không đổi được tiền tệ hay tỷ giá.',
  INVALID_IMAGE_PATH: 'Đường dẫn ảnh không hợp lệ, hãy tải lại ảnh.',
  DUPLICATE_ORDER_CODE: 'Mã đơn này đã có. Hãy đổi sang mã khác.',
  VN_SHIP_REQUIRED: 'Cần nhập phí ship nội địa VN (có thể là 0).',
  NOT_FULLY_PAID: 'Đơn chưa thanh toán đủ nên chưa thể hoàn tất.',
};
export function editorErrorText(e, { shipLocked = false } = {}) {
  if (shipLocked && e && e.code === 'ORDER_LOCKED') return 'Phí ship đã khóa vì đơn đã tất toán, không đổi được nữa.';
  if (e && EDITOR_ERRORS[e.code]) return EDITOR_ERRORS[e.code];
  return (e && e.message) || 'Có lỗi xảy ra, vui lòng thử lại.';
}

export function shareText({ customerName, orderCode, url }) {
  const name = str(customerName).trim() || 'bạn';
  return `Chào ${name}, shop gửi link theo dõi đơn ${orderCode}: ${url}`;
}
