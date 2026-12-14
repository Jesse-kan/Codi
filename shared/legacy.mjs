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

function appendNote(notes, extra) {
  if (!notes) return extra;
  const room = 2000 - extra.length - 1;
  return `${notes.length > room ? notes.slice(0, Math.max(0, room)) : notes}\n${extra}`;
}
function cut(v, max, add, label) {
  const t = str(v);
  if (t.length <= max) return t;
  add(`${label} quá dài (${fmt(t.length)} ký tự), đã cắt còn ${fmt(max)}.`);
  return t.slice(0, max);
}

// Old items only keep unitPrice and subtotalVnd (ship fee and profit were folded into the subtotal). The editor
// recomputes (unit*qty + ship) * rate + fee*qty, so the difference D = subtotal - unit*qty*rate has to be split
// back: the share that was profit goes to fee_val, the rest (a ship fee) to ship_fee in the order currency.
// mapItem only measures; allocateFees() does the split once the order-level profit is known.
function mapItem(raw, rate, add) {
  const it = isObj(raw) ? raw : {};
  const qty = Math.max(1, Math.round(num(it.qty) ?? 1));
  let unit = Math.max(0, num(it.unitPrice) ?? 0);
  const given = num(it.subtotalVnd);
  let sub = given != null && given >= 0 ? Math.round(given) : null;
  let diff = 0, ship = 0, fee = 0;
  if (rate > 0) {
    const base = unit * qty * rate;
    if (sub == null) sub = Math.round(base);
    else if (sub - base >= -0.5) diff = Math.max(0, sub - base);
    else { // inconsistent data: keep the subtotal, carried as a ship amount (no profit)
      unit = 0; ship = Number((sub / rate).toFixed(6));
      add(`sản phẩm "${str(it.name) || 'Sản phẩm'}": thành tiền nhỏ hơn đơn giá × tỷ giá, ghi theo thành tiền.`);
    }
  } else if (sub == null) sub = 0;
  const item = { name: cut(str(it.name) || 'Sản phẩm', 200, add, 'Tên sản phẩm'), qty, unit_price: unit, ship_fee: ship, fee_type: 'vnd', fee_val: fee, subtotal_vnd: sub };
  const variant = cut(it.variant, 200, add, 'Phân loại');
  if (variant) item.variant = variant;
  if (typeof it.image === 'string' && it.image) item.image = it.image;
  return { item, diff };
}

function allocateFees(mapped, rate, profit) {
  const total = mapped.reduce((n, m) => n + m.diff, 0);
  if (!(rate > 0) || total <= 0) return;
  const share = Math.min(1, Math.max(0, profit) / total);
  for (const { item, diff } of mapped) {
    if (diff <= 0) continue;
    item.fee_val = Number(((diff * share) / item.qty).toFixed(6));
    item.ship_fee = Number(((diff - diff * share) / rate).toFixed(6));
  }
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
    const profit = Math.round(num(o.profit) ?? 0);
    const mappedItems = Array.isArray(o.items) ? o.items.map((it) => mapItem(it, rate ?? 0, add)) : [];
    allocateFees(mappedItems, rate ?? 0, profit);
    let items = mappedItems.map((m) => m.item);
    const itemSum = items.reduce((s, it) => s + it.subtotal_vnd, 0);

    // sale price
    let sale = num(o.salePrice);
    if (sale == null || sale < 0) {
      sale = itemSum;
      add(`giá bán không hợp lệ, lấy tổng sản phẩm (${fmt(sale)}đ).`);
    }
    sale = Math.round(sale);
    if (items.length === 0) {
      // known rate: unit price = (sale - profit) / rate and the profit as fee, so the editor reproduces both
      const p = Math.min(sale, Math.max(0, profit));
      items = rate > 0
        ? [{ name: 'Đơn cũ', qty: 1, unit_price: Number(((sale - p) / rate).toFixed(6)), ship_fee: 0, fee_type: 'vnd', fee_val: p, subtotal_vnd: sale }]
        : [{ name: 'Đơn cũ', qty: 1, unit_price: 0, ship_fee: 0, fee_type: 'vnd', fee_val: sale, subtotal_vnd: sale }];
      add(rate > 0 ? 'không có sản phẩm, tạo 1 sản phẩm "Đơn cũ".' : 'không có sản phẩm, tạo 1 sản phẩm "Đơn cũ"; chưa có tỷ giá nên hãy nhập tỷ giá rồi kiểm tra lại giá.');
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

    // A paid order never loses its paid state. The old app rounded deposits to 1.000đ (so 100% or 50% of an odd
    // total can be a few đồng off), so the amount is clamped into [ceil(sale/2), sale] and the change is reported.
    let dep = null, shortfallNote = null;
    if (status === 'deposited' || status === 'completed') {
      dep = num(o.depositAmount);
      const floor = Math.floor((sale + 1) / 2); // ceil(sale / 2)
      if (dep != null) dep = Math.round(dep);
      if (dep == null || dep <= 0) {
        add('trạng thái đã cọc nhưng không có số tiền cọc, nhập thành chờ cọc.');
        status = 'pending'; dep = null;
      } else if (dep > sale) {
        add(`tiền cọc ${fmt(dep)}đ vượt giá bán ${fmt(sale)}đ${dep - sale < 1000 ? ' (do làm tròn 1.000đ của app cũ)' : ''}, ghi thành ${fmt(sale)}đ.`);
        dep = sale;
      } else if (dep < floor) {
        if (floor - dep < 1000 || status === 'completed') {
          // old app rounding (< 1.000đ), or a finished order whose payments still total sale + vnShip
          add(`tiền cọc ${fmt(dep)}đ thấp hơn mức tối thiểu 50% (${fmt(floor)}đ)${floor - dep < 1000 ? ' (do làm tròn của app cũ)' : ''}, nâng lên ${fmt(floor)}đ. Hãy kiểm tra lại.`);
          dep = floor;
        } else {
          // a real shortfall: never invent money. Imported unpaid, the old figure kept in the note.
          add(`CHÚ Ý: app cũ ghi đã cọc ${fmt(dep)}đ, thấp hơn mức tối thiểu 50% (${fmt(floor)}đ) nên nhập thành chờ cọc, chưa ghi khoản tiền nào. Số cũ được lưu vào ghi chú, hãy đối chiếu rồi xác nhận lại tiền cọc.`);
          shortfallNote = `App cũ ghi đã cọc ${fmt(dep)}đ`;
          status = 'pending'; dep = null;
        }
      }
    }

    const out = {
      legacy_id: legacyId,
      order_code: code,
      customer_name: cut(o.customerName, 200, add, 'Tên khách'),
      customer_phone: cut(o.customerPhone, 50, add, 'Số điện thoại'),
      eta: cut(o.eta, 200, add, 'Ngày dự kiến'),
      notes: shortfallNote ? appendNote(cut(o.notes, 2000, add, 'Ghi chú'), shortfallNote) : cut(o.notes, 2000, add, 'Ghi chú'),
      policy: cut(o.policy, 2000, add, 'Chính sách'),
      currency,
      sale_price: sale,
      profit,
      deposit_pct: pct,
      status,
      tracking_step: cs,
      items,
    };
    if (rate != null) out.exchange_rate = rate;
    // vn_ship null = "not entered yet"; only send it when the old order really had one
    if (status === 'completed' || cs === 4 || vnShip > 0) out.vn_ship = vnShip;
    if (typeof o.createdAt === 'string') {
      const t = Date.parse(o.createdAt);
      if (Number.isFinite(t) && t <= Date.now() && t >= Date.UTC(2000, 0, 1)) out.created_at = new Date(t).toISOString();
    }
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
  if (out.shop_name === 'Codi') delete out.shop_name; // the old app's default, not a real shop name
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
 * upload({name, bytes, contentType}) -> path. An error with code IMAGE_REJECTED (too big / bad type for the
 * bucket) only skips that image. Any other failure (network, auth, 5xx) keeps the whole order out of `orders`
 * and lists it in `failed`, so a re-run can finish it.
 */
export async function prepareImages(orders, { upload, onProgress } = {}) {
  const w = collector();
  const out = []; const failed = [];
  let done = 0;
  const total = orders.reduce((n, o) => n + (o.items || []).filter((i) => i && i.image).length, 0);
  for (const o of orders) {
    const items = [];
    let idx = 0, broken = false;
    for (const it of o.items || []) {
      const { image, ...rest } = it || {};
      idx++;
      if (image && !broken) {
        const label = `Đơn ${o.order_code}, sản phẩm ${idx}`;
        const d = decodeDataUrl(String(image));
        if (d.tooBig) w.add(`${label}: ảnh ${(d.size / 1048576).toFixed(1).replace('.', ',')} MB lớn hơn 5 MB nên bỏ qua ảnh.`);
        else if (d.error) w.add(`${label}: ${d.error}, bỏ qua ảnh.`);
        else {
          const name = `${String(o.legacy_id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}-${djb(String(o.legacy_id))}-${idx}.${d.ext}`;
          try { rest.image_path = await upload({ name, bytes: d.bytes, contentType: d.contentType }); }
          catch (e) {
            if (e && e.code === 'IMAGE_REJECTED') w.add(`${label}: ảnh không được chấp nhận, bỏ qua ảnh.`);
            else broken = true;
          }
        }
        done++;
        if (onProgress) onProgress(done, total);
      }
      items.push(rest);
    }
    if (broken) failed.push({ legacy_id: o.legacy_id, order_code: o.order_code });
    else out.push({ ...o, items });
  }
  return { orders: out, warnings: w.done(), failed };
}

const PHONE_RE = /^[0-9+\s.]{8,15}$/;
/** Same rules as the Cài đặt form; `banks` = valid bank ids. Returns the values safe to fill and a warning per skipped group. */
export function validateShopFill(settings, banks) {
  const fill = {}; const warnings = [];
  const s = isObj(settings) ? settings : {};
  if (s.shop_name) fill.shop_name = s.shop_name;
  if (s.deposit_policy) fill.deposit_policy = s.deposit_policy;
  if (s.shop_phone) {
    if (PHONE_RE.test(s.shop_phone)) fill.shop_phone = s.shop_phone;
    else warnings.push('Số điện thoại shop của app cũ không đúng định dạng nên không bổ sung.');
  }
  if (s.bank_number) {
    const num = String(s.bank_number).replace(/\s+/g, '');
    if (/^\d{6,20}$/.test(num) && s.bank_id && banks.includes(s.bank_id)) {
      fill.bank_id = s.bank_id; fill.bank_number = num;
      if (s.bank_owner) fill.bank_owner = s.bank_owner;
    } else warnings.push('Tài khoản ngân hàng của app cũ không hợp lệ (số tài khoản hoặc ngân hàng) nên không bổ sung.');
  }
  return { fill, warnings };
}

/**
 * importFn(orders) -> RPC result. Orders skipped with DUPLICATE_ORDER_CODE (a different order of the shop already
 * has that code) are resent with a suffixed code, up to maxRounds. Re-runs stay idempotent: the RPC checks
 * legacy_id before order_code. Throws like importFn, with e.partial = totals so far.
 */
export async function importWithDuplicateRetry(orders, importFn, { maxRounds = 4 } = {}) {
  const known = new Set(orders.map((o) => o.order_code));
  const byId = new Map(orders.map((o) => [o.legacy_id, o]));
  const first = await importFn(orders);
  const isDup = (r) => r && r.reason === 'DUPLICATE_ORDER_CODE';
  const total = { inserted: first?.inserted ?? 0, skipped_reasons: (first?.skipped_reasons ?? []).filter((r) => !isDup(r)), warnings: [...(first?.warnings ?? [])] };
  let skippedBase = (first?.skipped ?? 0) - (first?.skipped_reasons ?? []).filter(isDup).length;
  const unresolved = new Map((first?.skipped_reasons ?? []).filter(isDup).map((r) => [r.legacy_id, r]));
  const next = new Map(); const notes = [];
  const snapshot = () => ({ inserted: total.inserted, skipped: skippedBase + unresolved.size, skipped_reasons: [...total.skipped_reasons, ...unresolved.values()], warnings: [...total.warnings], notes: [...notes] });
  for (let round = 0; round < maxRounds && unresolved.size; round++) {
    const batch = [...unresolved.keys()].map((id) => {
      const o = byId.get(id); const base = o.order_code;
      let n = next.get(id) ?? 2;
      while (known.has(`${base}-${n}`)) n++;
      known.add(`${base}-${n}`); next.set(id, n + 1);
      return { ...o, order_code: `${base}-${n}` };
    });
    let r;
    try { r = await importFn(batch); }
    catch (e) {
      const snap = snapshot(), p = e && e.partial;
      if (e && typeof e === 'object') e.partial = { inserted: snap.inserted + (p?.inserted ?? 0), skipped: snap.skipped + (p?.skipped ?? 0), skipped_reasons: [...snap.skipped_reasons, ...(p?.skipped_reasons ?? [])], warnings: [...snap.warnings, ...(p?.warnings ?? [])] };
      throw e;
    }
    total.inserted += r?.inserted ?? 0;
    total.warnings.push(...(r?.warnings ?? []));
    const stillDup = new Set();
    for (const sk of r?.skipped_reasons ?? []) {
      if (isDup(sk)) stillDup.add(sk.legacy_id);
      else { total.skipped_reasons.push(sk); skippedBase += 1; unresolved.delete(sk.legacy_id); }
    }
    for (const b of batch) {
      if (stillDup.has(b.legacy_id) || !unresolved.has(b.legacy_id)) continue;
      unresolved.delete(b.legacy_id);
      notes.push(`Đơn ${byId.get(b.legacy_id).order_code}: mã trùng với một đơn đã có trong shop, đổi thành ${b.order_code}.`);
    }
  }
  return snapshot();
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
  return `Đơn ${who}: dữ liệu không hợp lệ nên chưa chuyển.`; // never show the server's English text
}
export const imageFailureText = (f) => `Đơn ${f?.order_code ?? '?'}: chưa chuyển vì lỗi tải ảnh, hãy chạy lại.`;
export function importSummary(r, { failed = false, total = null, imageFailed = 0 } = {}) {
  const inserted = r?.inserted ?? 0, skipped = r?.skipped ?? 0;
  if (failed) return `Đã chuyển ${inserted}/${total ?? '?'} đơn trước khi gặp lỗi, ${skipped + imageFailed} đơn bỏ qua. Bạn có thể chạy lại, các đơn đã chuyển sẽ không bị nhân đôi.`;
  const reasons = Array.isArray(r?.skipped_reasons) && r.skipped_reasons.length === skipped ? r.skipped_reasons : null;
  const dup = reasons ? reasons.filter((x) => x.reason === 'DUPLICATE_ORDER_CODE').length : 0;
  const already = reasons ? reasons.filter((x) => x.reason === 'ALREADY_IMPORTED').length : skipped;
  const bad = skipped - dup - already;
  const parts = [];
  if (already) parts.push(`${already} đã có từ trước`);
  if (dup) parts.push(`${dup} trùng mã`);
  if (bad) parts.push(`${bad} dữ liệu không hợp lệ`);
  if (imageFailed) parts.push(`${imageFailed} lỗi tải ảnh`);
  const n = skipped + imageFailed;
  if (inserted === 0 && n > 0 && !dup && !bad && !imageFailed) return `Không có đơn mới để chuyển: ${n} đơn đã có trong hệ thống.`;
  return `Đã chuyển ${inserted} đơn, bỏ qua ${n} đơn${parts.length ? ` (${parts.join(', ')})` : ''}`;
}
