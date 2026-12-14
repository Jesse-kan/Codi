// Map orders of the old single-browser Codi app (localStorage `codi_app_orders_v1` / backup .json) to the
// payload of the import_legacy_orders RPC (pure, no DOM, no network). Every order is kept; whatever had to
// be fixed is reported as a Vietnamese warning string.
import { CURRENCIES } from './fx.mjs';

export const LEGACY_ORDERS_KEY = 'codi_app_orders_v1';
export const LEGACY_SETTINGS_KEY = 'codi_app_settings_v1';
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_WARNINGS = 300;
const STATUSES = ['pending', 'deposited', 'completed', 'cancelled'];
const KNOWN = new Set(CURRENCIES.map((c) => c.code));
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null; }
  return null;
};
const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const fmt = (n) => Number(n).toLocaleString('vi-VN');

function collector() {
  const list = []; let extra = 0;
  return {
    add(msg) { if (list.length < MAX_WARNINGS) list.push(msg); else extra++; },
    done() { return extra ? [...list, `… và ${extra} cảnh báo khác.`] : list; },
  };
}

function mapItem(raw, rate) {
  const it = isObj(raw) ? raw : {};
  const qty = Math.max(1, Math.round(num(it.qty) ?? 1));
  const unit = Math.max(0, num(it.unitPrice) ?? 0);
  let sub = num(it.subtotalVnd);
  if (sub == null || sub < 0) sub = rate > 0 ? Math.round(unit * qty * rate) : 0;
  const out = { name: str(it.name) || 'Sản phẩm', qty, unit_price: unit, subtotal_vnd: Math.round(sub) };
  const variant = str(it.variant);
  if (variant) out.variant = variant;
  if (typeof it.image === 'string' && it.image) out.image = it.image;
  return out;
}

export function legacyToImport(oldOrders, oldSettings, opts = {}) {
  const w = collector();
  const autoRates = opts.autoRates || {};
  const settings = mapSettings(oldSettings);
  if (!Array.isArray(oldOrders)) {
    w.add('Dữ liệu đơn cũ không phải danh sách đơn nên chưa có đơn nào để chuyển.');
    return { orders: [], settings, warnings: w.done() };
  }
  const usedCodes = new Set();
  for (const o of oldOrders) if (isObj(o) && str(o.orderCode)) usedCodes.add(str(o.orderCode));
  const seenCodes = new Set();
  const seenIds = new Set();
  const orders = [];

  oldOrders.forEach((o, index) => {
    if (!isObj(o)) { w.add(`Mục số ${index + 1} không phải đơn hàng hợp lệ nên bị bỏ qua.`); return; }
    let code = str(o.orderCode);
    let legacyId = str(o.id);
    if (!legacyId) legacyId = `auto-${index + 1}`;
    if (!code) { code = `DON-${index + 1}`; usedCodes.add(code); }
    const label = code;
    const add = (m) => w.add(`Đơn ${label}: ${m}`);
    if (!str(o.orderCode)) add('thiếu mã đơn, đặt mã tạm theo thứ tự.');
    if (seenIds.has(legacyId)) {
      let n = 2; while (seenIds.has(`${legacyId}#${n}`)) n++;
      legacyId = `${legacyId}#${n}`;
      add('mã nội bộ bị trùng với đơn khác, đã đổi để không mất đơn.');
    }
    seenIds.add(legacyId);
    if (seenCodes.has(code)) {
      let n = 2; while (seenCodes.has(`${code}-${n}`) || usedCodes.has(`${code}-${n}`)) n++;
      const nc = `${code}-${n}`;
      w.add(`Đơn ${label}: mã đơn bị trùng, đổi thành ${nc}.`);
      code = nc;
    }
    seenCodes.add(code); usedCodes.add(code);

    // currency and rate
    let currency = str(o.currency).toUpperCase();
    if (!currency) { currency = 'VND'; add('thiếu loại tiền, đặt là VND.'); }
    else if (!KNOWN.has(currency)) add(`loại tiền ${currency} không có trong danh sách, giữ nguyên mã.`);
    let rate = num(o.exchangeRate);
    if (rate == null || rate <= 0) {
      if (currency === 'VND') { rate = 1; add('tỷ giá không hợp lệ, đặt là 1 (VND).'); }
      else if (Number(autoRates[currency]) > 0) { rate = Number(autoRates[currency]); add(`tỷ giá không hợp lệ, dùng tỷ giá hiện tại của ${currency} (${fmt(rate)}đ).`); }
      else { rate = null; add(`tỷ giá không hợp lệ và chưa có tỷ giá ${currency}, hãy nhập lại tỷ giá khi mở đơn.`); }
    }

    // items
    let items = Array.isArray(o.items) ? o.items.map((it) => mapItem(it, rate ?? 0)) : [];
    const itemSum = items.reduce((s, it) => s + it.subtotal_vnd, 0);

    // sale price
    let sale = num(o.salePrice);
    if (sale == null || sale < 0) {
      sale = itemSum;
      add(`giá bán không hợp lệ, lấy tổng sản phẩm (${fmt(sale)}đ).`);
    }
    sale = Math.round(sale);
    if (items.length === 0) {
      items = [{ name: 'Đơn cũ', qty: 1, unit_price: sale, subtotal_vnd: sale }];
      add('không có sản phẩm, tạo 1 sản phẩm "Đơn cũ".');
    }

    // deposit percent
    let pct = num(o.depositPct);
    if (pct == null) { pct = 50; add('thiếu tỷ lệ cọc, đặt là 50%.'); }
    else {
      pct = Math.round(pct);
      if (pct < 50 || pct > 100) { const c = Math.min(100, Math.max(50, pct)); add(`tỷ lệ cọc ${pct}% ngoài khoảng 50–100%, đổi thành ${c}%.`); pct = c; }
    }

    // status / deposit / settlement
    let status = str(o.status);
    if (!STATUSES.includes(status)) { add(`trạng thái "${status || 'trống'}" không hợp lệ, đặt là chờ cọc.`); status = 'pending'; }
    let step = num(o.trackingStep);
    if (step == null) step = 0;
    const cs = Math.min(4, Math.max(0, Math.round(step)));
    if (cs !== step) add(`bước theo dõi ${step} không hợp lệ, đổi thành ${cs}.`);
    let vnShip = num(o.vnShip);
    if (vnShip == null) vnShip = 0;
    else if (vnShip < 0) { add('phí ship nội địa âm, đặt là 0.'); vnShip = 0; }
    vnShip = Math.round(vnShip);

    let dep = null;
    if (status === 'deposited' || status === 'completed') {
      dep = num(o.depositAmount);
      const floor = Math.floor((sale + 1) / 2); // ceil(sale / 2)
      if (dep != null) dep = Math.round(dep);
      if (dep == null || dep <= 0) {
        // the server downgrades this too; do it here so the warning is in Vietnamese and says what happened
        add(`trạng thái đã cọc nhưng không có số tiền cọc, nhập thành chờ cọc.`);
        status = 'pending'; dep = null;
      } else if (dep > sale) {
        add(`tiền cọc ${fmt(dep)}đ vượt giá bán ${fmt(sale)}đ, nhập thành chờ cọc (không ghi khoản tiền).`);
        status = 'pending'; dep = null;
      } else if (dep < floor) {
        if (floor - dep < 1000) {
          add(`tiền cọc ${fmt(dep)}đ thấp hơn mức tối thiểu 50% (${fmt(floor)}đ) do làm tròn của app cũ, nâng lên ${fmt(floor)}đ.`);
          dep = floor;
        } else {
          add(`tiền cọc ${fmt(dep)}đ thấp hơn mức tối thiểu 50% (${fmt(floor)}đ), nhập thành chờ cọc (không ghi khoản tiền).`);
          status = 'pending'; dep = null;
        }
      }
    }

    const out = {
      legacy_id: legacyId,
      order_code: code,
      customer_name: str(o.customerName),
      customer_phone: str(o.customerPhone),
      eta: str(o.eta),
      notes: str(o.notes),
      policy: str(o.policy),
      currency,
      sale_price: sale,
      profit: Math.round(num(o.profit) ?? 0),
      deposit_pct: pct,
      vn_ship: vnShip,
      status,
      tracking_step: cs,
      items,
    };
    if (rate != null) out.exchange_rate = rate;
    if (dep != null) {
      out.deposit_amount = dep;
      if (status === 'completed') {
        const stl = Math.max(0, sale - dep) + vnShip;
        if (stl > 0) out.settlement_amount = stl;
      }
    }
    orders.push(out);
  });

  return { orders, settings, warnings: w.done() };
}

function mapSettings(s) {
  if (!isObj(s)) return {};
  const map = { shopName: 'shop_name', shopPhone: 'shop_phone', bankId: 'bank_id', bankNumber: 'bank_number', bankOwner: 'bank_owner', depositPolicy: 'deposit_policy' };
  const out = {};
  for (const [k, v] of Object.entries(map)) if (typeof s[k] === 'string' && s[k].trim()) out[v] = s[k].trim();
  return out;
}

// ---------------------------------------------------------------- reading the source
const NOT_BACKUP = 'Không phải file sao lưu của Codi (không thấy danh sách đơn). Hãy chọn file đã xuất từ nút "Xuất sao lưu (.json)" của app cũ.';
/** Text of a backup .json (object {app,version,settings,orders}) or a bare orders array. Never throws. */
export function parseLegacyText(text) {
  const fail = (error) => ({ orders: [], settings: null, error });
  if (typeof text !== 'string' || text.trim() === '') return fail('File trống, hãy chọn file sao lưu (.json) của app cũ.');
  let data;
  try { data = JSON.parse(text); } catch { return fail('File không đọc được: không phải JSON hợp lệ. Hãy chọn đúng file sao lưu (.json) của app cũ.'); }
  if (Array.isArray(data)) return { orders: data, settings: null };
  if (isObj(data) && Array.isArray(data.orders)) return { orders: data.orders, settings: isObj(data.settings) ? data.settings : null };
  return fail(NOT_BACKUP);
}

/** Raw strings of the two localStorage keys of the old app (either may be null). */
export function parseLegacyStorage(ordersRaw, settingsRaw) {
  const none = 'Không tìm thấy đơn nào của app cũ trên trình duyệt này. Nếu app cũ ở máy hoặc địa chỉ khác, hãy xuất file sao lưu (.json) bên đó rồi dùng "Nhập file sao lưu".';
  if (typeof ordersRaw !== 'string' || ordersRaw.trim() === '') return { orders: [], settings: null, error: none };
  let orders;
  try { orders = JSON.parse(ordersRaw); } catch { return { orders: [], settings: null, error: 'Dữ liệu đơn cũ trên trình duyệt này bị hỏng, hãy dùng file sao lưu (.json).' }; }
  if (!Array.isArray(orders) || orders.length === 0) return { orders: [], settings: null, error: none };
  let settings = null;
  try { const s = typeof settingsRaw === 'string' ? JSON.parse(settingsRaw) : null; settings = isObj(s) ? s : null; } catch { settings = null; }
  return { orders, settings };
}

// ---------------------------------------------------------------- images
function djb(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(16); }

/** Decode a data URL: {contentType, bytes} or {error}. The size is checked before anything is decoded. */
function decodeDataUrl(url) {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(url);
  if (!m) return { error: 'không phải ảnh nhúng trong dữ liệu' };
  const type = m[1].toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) return { error: `định dạng ảnh ${type} không được hỗ trợ` };
  const b64 = m[2];
  const size = Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  if (size > MAX_IMAGE_BYTES) return { tooBig: true, size };
  let bin;
  try { bin = atob(b64); } catch { return { error: 'dữ liệu ảnh bị hỏng' }; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { contentType: type === 'image/jpg' ? 'image/jpeg' : type, ext, bytes };
}

/**
 * Upload the embedded images and replace `image` with `image_path`.
 * upload({name, bytes, contentType}) -> path (throws on failure). A failure only skips that image.
 */
export async function prepareImages(orders, { upload, onProgress } = {}) {
  const w = collector();
  const out = [];
  let done = 0;
  const total = orders.reduce((n, o) => n + (o.items || []).filter((i) => i && i.image).length, 0);
  for (const o of orders) {
    const items = [];
    let idx = 0;
    for (const it of o.items || []) {
      const { image, ...rest } = it || {};
      idx++;
      if (image) {
        const label = `Đơn ${o.order_code}, sản phẩm ${idx}`;
        const d = decodeDataUrl(String(image));
        if (d.tooBig) w.add(`${label}: ảnh ${(d.size / 1048576).toFixed(1).replace('.', ',')} MB lớn hơn 5 MB nên bỏ qua ảnh.`);
        else if (d.error) w.add(`${label}: ${d.error}, bỏ qua ảnh.`);
        else {
          const name = `${String(o.legacy_id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}-${djb(String(o.legacy_id))}-${idx}.${d.ext}`;
          try { rest.image_path = await upload({ name, bytes: d.bytes, contentType: d.contentType }); }
          catch { w.add(`${label}: tải ảnh lên không được, bỏ qua ảnh.`); }
        }
        done++;
        if (onProgress) onProgress(done, total);
      }
      items.push(rest);
    }
    out.push({ ...o, items });
  }
  return { orders: out, warnings: w.done() };
}

// ---------------------------------------------------------------- messages for the result screen
const SERVER_WARNINGS = {
  NO_DEPOSIT_AMOUNT: 'đơn đã cọc nhưng thiếu số tiền cọc, nhập thành chờ cọc.',
  DEPOSIT_OUT_OF_RANGE: 'tiền cọc thấp hơn 50% hoặc vượt giá bán, nhập thành chờ cọc (không ghi khoản tiền).',
  DEPOSIT_IGNORED_PENDING: 'đơn chờ cọc có kèm số tiền cọc, bỏ qua số tiền này.',
  VN_SHIP_DEFAULTED: 'đơn ở bước "Về kho" thiếu phí ship nội địa, đặt là 0đ.',
  COMPLETED_DOWNGRADED: 'đơn hoàn tất nhưng không có khoản thanh toán cuối, nhập thành đã cọc.',
};
export function serverWarningText(w) {
  if (!isObj(w)) return 'Có một cảnh báo từ máy chủ.';
  const who = str(w.order_code) || str(w.legacy_id) || '?';
  const text = SERVER_WARNINGS[w.code] || `máy chủ đã điều chỉnh đơn này${w.code ? ` (${w.code})` : ''}.`;
  return `Đơn ${who}: ${text}`;
}
export function skippedReasonText(s) {
  const who = (isObj(s) && (str(s.order_code) || str(s.legacy_id))) || '?';
  const r = isObj(s) ? str(s.reason) : '';
  if (r === 'ALREADY_IMPORTED') return `Đơn ${who}: đã có trong hệ thống (đã chuyển trước đó).`;
  if (r === 'DUPLICATE_ORDER_CODE') return `Đơn ${who}: trùng mã với một đơn đã có trong shop, chưa chuyển.`;
  if (r === 'MISSING_LEGACY_ID' || r === 'MISSING_ORDER_CODE') return `Đơn ${who}: thiếu mã nên chưa chuyển.`;
  if (r === 'INVALID_AMOUNT') return `Đơn ${who}: có số tiền không hợp lệ nên chưa chuyển.`;
  if (r === 'INVALID_DEPOSIT_PCT') return `Đơn ${who}: tỷ lệ cọc không hợp lệ nên chưa chuyển.`;
  return `Đơn ${who}: không chuyển được${r ? ` (${r})` : ''}.`;
}
export function importSummary(r, { failed = false, total = null } = {}) {
  const inserted = r?.inserted ?? 0, skipped = r?.skipped ?? 0;
  if (failed) return `Đã chuyển ${inserted}/${total ?? '?'} đơn trước khi gặp lỗi, ${skipped} đơn bỏ qua. Bạn có thể chạy lại, các đơn đã chuyển sẽ không bị nhân đôi.`;
  if (inserted === 0 && skipped > 0) return `Không có đơn mới để chuyển: ${skipped} đơn đã có trong hệ thống.`;
  return `Đã chuyển ${inserted} đơn, bỏ qua ${skipped} đơn đã có`;
}
