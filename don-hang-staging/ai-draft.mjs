// Quick order entry (phase 3), browser side. Pure helpers (tested) plus one image-shrink helper that needs a browser.
// The AI only drafts: anything it could not read stays blank and is highlighted so the owner types it by hand.
import { emptyItem } from './editor.mjs';

const blankItem = (it) => !String(it.name ?? '').trim() && !String(it.unitPrice ?? '').trim() && !String(it.variant ?? '').trim();

export const FREE_TIER_NOTICE = 'Đang dùng Gemini bản miễn phí: Google có thể dùng nội dung gửi lên để cải thiện sản phẩm. Hãy che bớt thông tin nhạy cảm (địa chỉ, số tài khoản) trong ảnh.';
export const PAID_TIER_NOTICE = 'Đang dùng Gemini gói trả phí: Google không dùng nội dung này để huấn luyện mô hình.';

/**
 * Puts an AI draft into the order form without overwriting what the owner already typed.
 * Returns { form, needs } where needs is the list of "data-f" keys to highlight:
 * "customerName", "customerPhone", "currency", or "items.<index>.<name|qty|unitPrice>".
 * `rateFor(code)` returns the rate input text for a currency ('' when unknown).
 */
export function applyDraft(form, draft, { rateFor = () => '' } = {}) {
  const f = { ...form, items: form.items.map((i) => ({ ...i })) };
  const needs = [];
  const put = (key, value, missingKey) => {
    const current = String(f[key] ?? '').trim();
    if (current) return;
    if (value) f[key] = value; else needs.push(missingKey);
  };
  put('customerName', draft?.customer_name || '', 'customerName');
  put('customerPhone', draft?.customer_phone || '', 'customerPhone');
  if (!String(f.notes ?? '').trim() && draft?.notes) f.notes = draft.notes;

  const base = f.items.filter((i) => !blankItem(i));
  const fresh = (Array.isArray(draft?.items) ? draft.items : []).map((d) => ({
    ...emptyItem(),
    name: d.name ?? '', variant: d.variant ?? '',
    qty: d.qty == null ? '' : String(d.qty), unitPrice: d.unit_price == null ? '' : String(d.unit_price),
  }));
  // Currency: only change it on a form that has no items yet, so a typed order keeps its own currency and rate.
  if (!base.length && draft?.currency && draft.currency !== f.currency) {
    f.currency = draft.currency;
    f.rate = draft.currency === 'VND' ? '1' : rateFor(draft.currency);
  }
  if (!draft?.currency) needs.push('currency');
  f.items = [...base, ...fresh];
  if (!f.items.length) f.items = [emptyItem()];
  if (!fresh.length) needs.push(`items.${f.items.length - 1}.name`);
  fresh.forEach((it, i) => {
    const at = base.length + i;
    if (!it.name.trim()) needs.push(`items.${at}.name`);
    if (!it.qty) needs.push(`items.${at}.qty`);
    if (!it.unitPrice) needs.push(`items.${at}.unitPrice`);
  });
  return { form: f, needs };
}

/** Which input a highlight key refers to: { f, it } with it = item index or null. */
export function needsTarget(key) {
  const m = /^items\.(\d+)\.(name|qty|unitPrice)$/.exec(key);
  return m ? { f: m[2], it: Number(m[1]) } : { f: key, it: null };
}

/** Vietnamese sentence summarising what the AI could not read, for the toast after filling the form. */
export function needsSummary(needs) {
  const labels = [];
  const add = (s) => { if (!labels.includes(s)) labels.push(s); };
  for (const k of needs) {
    const t = needsTarget(k);
    if (t.f === 'customerName') add('tên khách');
    else if (t.f === 'customerPhone') add('số điện thoại');
    else if (t.f === 'currency') add('đơn vị tiền');
    else if (t.f === 'name') add('tên món');
    else if (t.f === 'qty') add('số lượng');
    else if (t.f === 'unitPrice') add('đơn giá');
  }
  return labels.length ? `Cần bạn nhập tay: ${labels.join(', ')}.` : 'AI đã điền đủ. Hãy xem lại trước khi lưu.';
}

/** Target size of a shrunk image: longest side at most `max`, never enlarged. */
export function shrinkSize(width, height, max = 1280) {
  const w = Number(width), h = Number(height);
  if (!(w > 0) || !(h > 0)) return null;
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Error text from a failed order-ai call (the function answers { status:'error', message }). */
export function aiErrorText(status, message) {
  if (message) return message;
  if (status === 429) return 'Hôm nay đã dùng hết lượt nhập nhanh bằng AI. Mai dùng tiếp hoặc nhập tay.';
  if (status === 401) return 'Phiên đăng nhập hết hạn, hãy đăng nhập lại.';
  if (status === 403) return 'Chỉ chủ shop mới dùng được nhập nhanh bằng AI.';
  return 'Chưa nhập nhanh được. Thử lại hoặc nhập tay.';
}

/**
 * Browser only: shrinks an image File to a JPEG (max 1280px) and returns { mime, data (base64, no prefix) }.
 * Re-encoding through a canvas also drops EXIF data (GPS, camera). Never called from tests.
 */
export async function shrinkImageFile(file, { max = 1280, maxChars = 2_000_000 } = {}) {
  const bitmap = await createImageBitmap(file);
  const size = shrinkSize(bitmap.width, bitmap.height, max);
  if (!size) throw new Error('Ảnh không hợp lệ.');
  const canvas = document.createElement('canvas');
  canvas.width = size.width; canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close?.();
  for (const q of [0.82, 0.7, 0.55]) {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (!blob) continue;
    const data = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1] ?? '');
      r.onerror = () => rej(new Error('Không đọc được ảnh.'));
      r.readAsDataURL(blob);
    });
    if (data.length <= maxChars) return { mime: 'image/jpeg', data };
  }
  throw new Error('Ảnh quá lớn. Hãy chọn ảnh nhỏ hơn.');
}
