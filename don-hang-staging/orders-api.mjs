import {authOptions} from '../shared/auth.mjs';
// Owner-side data layer for the shared orders app (Task 8a).
// Works in the browser and under `node --test`: no DOM access at import time, and the
// supabase client is injectable (createOrdersApi({client, storage, config, location})).
// The default instance (named exports below) builds its client lazily from window.CODI_CLOUD
// with the same supabase-js version as Studio, so it shares Studio's same-origin session.

const SUPABASE_JS = 'https://esm.sh/@supabase/supabase-js@2.95.3';
export const ACTIVE_WORKSPACE_KEY = 'codi_active_workspace';
const IMPORT_CHUNK = 200;
const ORDER_LIST_LIMIT = 200;
const ACTIVITY_LIMIT = 50;

// ---------------------------------------------------------------- errors
export class OrdersApiError extends Error {
  constructor(code, message, detail = null) {
    super(message || code);
    this.name = 'OrdersApiError';
    this.code = code;
    this.detail = detail;
  }
}
/** VERSION_CONFLICT: someone else changed the order. `by` is their label, `at` the timestamp. */
export class ConflictError extends OrdersApiError {
  constructor(detail) {
    super('VERSION_CONFLICT', 'Đơn vừa được cập nhật bởi người khác.', detail);
    this.name = 'ConflictError';
    this.by = detail?.by ?? null;
    this.at = detail?.at ?? null;
  }
}
/** DEPOSIT_BELOW_FLOOR: amount is `shortBy` below the minimum deposit (`floor` = minimum deposit). */
export class FloorError extends OrdersApiError {
  constructor(detail) {
    super('DEPOSIT_BELOW_FLOOR', 'Số tiền cọc thấp hơn mức tối thiểu.', detail);
    this.name = 'FloorError';
    this.shortBy = detail?.shortBy ?? null;
    this.floor = detail?.floor ?? null;
  }
}
/** SETTLEMENT_BELOW_DUE: separate class from FloorError (different meaning: remaining balance, `due`). */
export class SettlementError extends OrdersApiError {
  constructor(detail) {
    super('SETTLEMENT_BELOW_DUE', 'Số tiền thanh toán còn thiếu.', detail);
    this.name = 'SettlementError';
    this.shortBy = detail?.shortBy ?? null;
    this.due = detail?.due ?? null;
  }
}

const MESSAGES = {
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  NOT_FOUND: 'Không tìm thấy đơn hàng.',
  RATE_LOCKED: 'Tỷ giá đã khóa sau khi nhận tiền.',
  ORDER_LOCKED: 'Đơn đã khóa, không thể chỉnh sửa.',
  INVALID_STATE: 'Trạng thái đơn không cho phép thao tác này.',
  VN_SHIP_REQUIRED: 'Cần nhập phí ship nội địa VN (có thể là 0).',
  NOT_FULLY_PAID: 'Đơn chưa thanh toán đủ.',
  DUPLICATE_ORDER_CODE: 'Mã đơn đã tồn tại.',
  ORDER_CODE_REQUIRED: 'Cần nhập mã đơn.',
  DEPOSIT_EXISTS: 'Đơn đã có tiền cọc.',
  DEPOSIT_REQUIRED: 'Đơn chưa có tiền cọc.',
  SETTLEMENT_EXISTS: 'Đơn đã có khoản thanh toán cuối.',
  INVALID_AMOUNT: 'Số tiền không hợp lệ.',
  INVALID_STEP: 'Bước theo dõi không hợp lệ.',
  INVALID_LEAD_DAYS: 'Số ngày dự kiến phải từ 1 đến 120.',
  INVALID_ORDERED_AT: 'Ngày đặt hàng không hợp lệ hoặc ở tương lai.',
  INVALID_DEPOSIT_PCT: 'Tỷ lệ cọc phải từ 10% đến 100%.',
  INVALID_IMAGE_PATH: 'Đường dẫn ảnh không hợp lệ.',
  INVALID_PAYLOAD: 'Dữ liệu gửi lên không hợp lệ.',
  REPORT_NOT_OPEN: 'Báo chuyển khoản này đã được xử lý.',
  ENTRY_CONFLICT: 'Giao dịch đã thay đổi. Tải lại sổ để kiểm tra.',
  INVALID_PERIOD: 'Chọn kỳ báo cáo tối đa 366 ngày.',
  INVALID_ENTRY: 'Kiểm tra ngày và số tiền của giao dịch.',
  INVALID_SOURCE: 'Bài hoặc món đã chọn không còn dùng được. Tải lại rồi chọn lại.',
  NO_WORKSPACE: 'Chưa chọn cửa hàng.',
};

function parseDetail(d) {
  if (d == null || d === '') return null;
  if (typeof d === 'object') return d;
  try { const v = JSON.parse(d); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

/** Convert a supabase/PostgREST error into one of the error classes above. */
export function toApiError(error) {
  if (error instanceof OrdersApiError) return error;
  const raw = String(error?.message ?? '').trim();
  if (/jwt expired|invalid jwt|jwt.*(malformed|invalid)|not authenticated|auth session missing/i.test(raw)) {
    return new OrdersApiError('AUTH_EXPIRED', 'Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.');
  }
  const detail = parseDetail(error?.details);
  const known = /^[A-Z][A-Z0-9_]+$/.test(raw) ? raw : (raw.match(/\b(VERSION_CONFLICT|DEPOSIT_BELOW_FLOOR|SETTLEMENT_BELOW_DUE|[A-Z]{2,}(?:_[A-Z]+)+)\b/)?.[1] ?? null);
  switch (known) {
    case 'VERSION_CONFLICT': return new ConflictError(detail);
    case 'DEPOSIT_BELOW_FLOOR': return new FloorError(detail);
    case 'SETTLEMENT_BELOW_DUE': return new SettlementError(detail);
    default: {
      const code = known ?? 'UNKNOWN';
      return new OrdersApiError(code, MESSAGES[code] ?? (raw || 'Có lỗi xảy ra, vui lòng thử lại.'), detail);
    }
  }
}

// ---------------------------------------------------------------- pure helpers
/** origin + path prefix before the `don-hang-staging/` segment (no trailing slash). */
export function defaultLinkBase(loc = globalThis.location) {
  if (!loc) throw new OrdersApiError('NO_LOCATION', 'Không xác định được địa chỉ trang.');
  const path = loc.pathname || '/';
  const i = path.indexOf('don-hang-staging/');
  const prefix = i >= 0 ? path.slice(0, i) : path.replace(/[^/]*$/, '');
  return (loc.origin + prefix).replace(/\/+$/, '');
}
export function customerLinkUrl(token, base, loc) {
  const b = (base ?? defaultLinkBase(loc)).replace(/\/+$/, '');
  return `${b}/don/#${token}`;
}
export function shareMessage({ customerName, orderCode, url }) {
  return `Chào ${customerName}, shop gửi link theo dõi đơn ${orderCode}: ${url}`;
}

// PostgREST or() values: drop characters that are filter syntax or ilike wildcards.
function searchPattern(q) {
  const clean = String(q).replace(/[%_,()"\\*]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? `*${clean}*` : '';
}

const ORDER_COLUMNS = 'id,workspace_id,order_code,customer_name,customer_phone,eta,notes,policy,currency,exchange_rate,rate_locked,sale_price,profit,deposit_pct,vn_ship,status,tracking_step,customer_token,version,updated_by,created_at,updated_at,ordered_at,lead_days,due_date,source_kind,source_post_id,source_channel';
const ITEM_COLUMNS = 'id,position,name,variant,qty,unit_price,ship_fee,fee_type,fee_val,subtotal_vnd,image_path,product_id';
const TRACKING_COLUMNS = 'id,leg,code,carrier,note';
const PAYMENT_COLUMNS = 'id,kind,amount,confirmed_by,confirmed_at';
const REPORT_COLUMNS = 'id,kind,amount,status,created_at';
const ACTIVITY_COLUMNS = 'id,order_id,actor,actor_label,action,detail,at';

// ---------------------------------------------------------------- factory
export function createOrdersApi({ client, storage, config, location, fetchImpl } = {}) {
  let clientPromise;
  const getClient = () => {
    if (!clientPromise) {
      clientPromise = (async () => {
        if (client) return typeof client === 'function' ? client() : client;
        const cfg = config ?? globalThis.window?.CODI_CLOUD;
        if (!cfg?.url || !cfg.publishableKey) throw new OrdersApiError('NO_CONFIG', 'Thiếu cấu hình Codi Cloud.');
        const { createClient } = await import(SUPABASE_JS);
        return createClient(cfg.url, cfg.publishableKey, authOptions());
      })();
      clientPromise.catch(() => { clientPromise = undefined; });
    }
    return clientPromise;
  };
  let memory = new Map();
  // Never throws: localStorage can be missing or blocked (private mode, sandboxed iframe).
  const store = () => {
    const base = storage ?? (() => { try { return globalThis.sessionStorage ?? globalThis.localStorage; } catch { return undefined; } })();
    return {
      getItem(k) {
        try { if (base) return base.getItem(k) ?? (memory.has(k) ? memory.get(k) : null); } catch { /* fall back */ }
        return memory.has(k) ? memory.get(k) : null;
      },
      setItem(k, v) {
        memory.set(k, String(v));
        try { base?.setItem(k, v); } catch { /* kept in memory */ }
      },
    };
  };
  // Order ids of the active workspace seen by listOrders/getOrder (for filtering payment_reports events).
  const knownOrderIds = new Set();
  const here = () => location ?? globalThis.location;

  async function rpc(name, params) {
    const { data, error } = await (await getClient()).rpc(name, params);
    if (error) throw toApiError(error);
    return data;
  }
  async function query(builder) {
    const res = await builder;
    if (res.error) throw toApiError(res.error);
    return res;
  }

  async function session() {
    const { data, error } = await (await getClient()).auth.getSession();
    if (error) throw toApiError(error);
    return data.session;
  }
  // Calls cb() when the session ends (sign-out elsewhere, refresh failure). Resolves to an unsubscribe fn.
  async function onSignedOut(cb) {
    const { data } = (await getClient()).auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') cb(); });
    return () => data?.subscription?.unsubscribe?.();
  }
  async function signOut() {
    const { error } = await (await getClient()).auth.signOut({ scope: 'local' });
    if (error) throw toApiError(error);
  }

  // ---- workspaces
  async function listWorkspaces() {
    const rows = (await rpc('my_workspaces', undefined)) ?? [];
    return rows.map((r) => ({ id: r.workspace_id, shopName: r.shop_name ?? null }));
  }
  function setActiveWorkspace(id) {
    if (store().getItem(ACTIVE_WORKSPACE_KEY) !== id) knownOrderIds.clear();
    store().setItem(ACTIVE_WORKSPACE_KEY, id);
  }
  async function activeWorkspace() {
    const list = await listWorkspaces();
    if (list.length === 0) return null;
    if (list.length === 1) { setActiveWorkspace(list[0].id); return list[0]; }
    const stored = store().getItem(ACTIVE_WORKSPACE_KEY);
    return list.find((w) => w.id === stored) ?? null;
  }
  async function requireWorkspace(expectedId) {
    const w = await activeWorkspace();
    if (!w) throw new OrdersApiError('NO_WORKSPACE', MESSAGES.NO_WORKSPACE);
    if (expectedId && w.id !== expectedId) {
      throw new OrdersApiError('WORKSPACE_CHANGED', 'Shop đã thay đổi ở tab khác. Hãy chọn lại shop hoặc tải lại trang.');
    }
    return w;
  }

  // ---- reads
  async function listOrders({ status, q } = {}) {
    const w = await requireWorkspace();
    let b = (await getClient()).from('orders').select(ORDER_COLUMNS).eq('workspace_id', w.id);
    if (status) b = b.eq('status', status);
    const pat = q ? searchPattern(q) : '';
    if (pat) b = b.or(`order_code.ilike.${pat},customer_name.ilike.${pat},customer_phone.ilike.${pat}`);
    b = b.order('updated_at', { ascending: false }).limit(ORDER_LIST_LIMIT);
    const { data } = await query(b);
    for (const o of data ?? []) if (o?.id) knownOrderIds.add(o.id);
    return data ?? [];
  }

  // Order + children via embedding (1 query) and the latest activity (1 query), in parallel.
  // Result mirrors the RPC order json (items, tracking, payments, open_reports, last_activity) plus `activity`.
  async function getOrder(id, workspaceId) {
    const inShop = q => workspaceId ? q.eq('workspace_id', workspaceId) : q;
    const c = await getClient();
    const select = `${ORDER_COLUMNS},order_items(${ITEM_COLUMNS}),order_tracking(${TRACKING_COLUMNS}),order_payments(${PAYMENT_COLUMNS}),payment_reports(${REPORT_COLUMNS})`;
    const [o, a] = await Promise.all([
      query(inShop(c.from('orders').select(select).eq('id', id)).eq('payment_reports.status', 'open').maybeSingle()),
      query(inShop(c.from('order_activity').select(ACTIVITY_COLUMNS).eq('order_id', id))
        .order('at', { ascending: false }).order('id', { ascending: false }).limit(ACTIVITY_LIMIT)),
    ]);
    const row = o.data;
    if (!row) return null;
    const { order_items, order_tracking, order_payments, payment_reports, ...rest } = row;
    const activity = a.data ?? [];
    knownOrderIds.add(row.id);
    const legOrder = { cn: 0, intl: 1, vn: 2 };
    return {
      ...rest,
      items: [...(order_items ?? [])].sort((x, y) => (x.position ?? 0) - (y.position ?? 0)),
      tracking: [...(order_tracking ?? [])].sort((x, y) => (legOrder[x.leg] ?? 3) - (legOrder[y.leg] ?? 3) || String(x.code ?? '').localeCompare(String(y.code ?? ''))),
      payments: [...(order_payments ?? [])].sort((x, y) => String(x.confirmed_at).localeCompare(String(y.confirmed_at))),
      open_reports: [...(payment_reports ?? [])].sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))),
      // only the uuid is on the orders table; take the label from the activity row by that actor if present
      updated_by_label: activity.find((x) => x.actor && x.actor === rest.updated_by)?.actor_label ?? null,
      activity,
      last_activity: activity[0] ?? null,
    };
  }

  // "Cần check": open orders not at the warehouse yet that are overdue or due within 2 days.
  // The rule lives in SQL (orders_to_check), so the app and the Telegram reminder (phase 2) agree.
  async function listOrdersToCheck() {
    const w = await requireWorkspace();
    const data = await rpc('orders_to_check', { p_workspace: w.id });
    return { today: data?.today ?? null, items: Array.isArray(data?.items) ? data.items : [], noDeadline: Number(data?.no_deadline) || 0 };
  }

  async function countRows(builder) {
    const res = await query(builder);
    return res.count ?? 0;
  }
  async function postsPending(c, workspaceId) {
    try {
      const { data, error } = await c.functions.invoke('studio-api', { body: { action: 'read', workspace_id: workspaceId } });
      if (error || !data || !Array.isArray(data.posts)) return 0;
      return data.posts.filter((p) => p && p.status === 'Draft').length;
    } catch { return 0; }
  }
  async function todayCounts() {
    const w = await requireWorkspace();
    const c = await getClient();
    const [reportsOpen, toOrder, posts] = await Promise.all([
      countRows(c.from('payment_reports').select('id,orders!inner(workspace_id)', { count: 'exact', head: true })
        .eq('status', 'open').eq('orders.workspace_id', w.id)),
      countRows(c.from('orders').select('id', { count: 'exact', head: true })
        .eq('workspace_id', w.id).eq('status', 'deposited').eq('tracking_step', 0)),
      postsPending(c, w.id),
    ]);
    return { reportsOpen, toOrder, postsPending: posts };
  }

  // ---- additive reads for the owner shell (Task 8b-1): all covered by owner-read RLS policies
  // Open payment reports of the active shop, each with its order ({id, order_code, customer_name, version}).
  async function listOpenReports() {
    const w = await requireWorkspace();
    const c = await getClient();
    const { data } = await query(c.from('payment_reports')
      .select(`${REPORT_COLUMNS},order_id,orders!inner(id,order_code,customer_name,version,workspace_id)`)
      .eq('status', 'open').eq('orders.workspace_id', w.id)
      .order('created_at', { ascending: true }));
    return (data ?? []).map(({ orders, ...r }) => ({ ...r, order: orders ?? null }));
  }
  async function getSettings(expectedId) {
    const w = await requireWorkspace(expectedId);
    const { data } = await query((await getClient()).from('shop_settings').select('shop_name,shop_phone,bank_id,bank_number,bank_owner,deposit_policy,default_deposit_pct,telegram_chat_id').eq('workspace_id', w.id).maybeSingle());
    return data ?? {};
  }
  // fx_rates is readable by any signed-in user; overrides are per shop. Both as {CODE: vndPerUnit}.
  async function getFxData(expectedId) {
    const w = await requireWorkspace(expectedId);
    const c = await getClient();
    const [r, o] = await Promise.all([
      query(c.from('fx_rates').select('code,vnd_per_unit')),
      query(c.from('fx_overrides').select('code,vnd_per_unit').eq('workspace_id', w.id)),
    ]);
    const map = (rows) => Object.fromEntries((rows ?? []).map((x) => [x.code, Number(x.vnd_per_unit)]));
    return { rates: map(r.data), overrides: map(o.data) };
  }
  // Newest activity row per order id: {orderId: row}.
  async function latestActivity(orderIds) {
    const ids = [...new Set((orderIds ?? []).filter(Boolean))];
    if (!ids.length) return {};
    const { data } = await query((await getClient()).from('order_activity').select(ACTIVITY_COLUMNS)
      .in('order_id', ids).order('at', { ascending: false }).limit(Math.min(1000, ids.length * 10)));
    const out = {};
    for (const a of data ?? []) if (!out[a.order_id]) out[a.order_id] = a;
    return out;
  }

  // ---- writes (one wrapper per RPC)
  async function financeReport(workspaceId, start, end) {
    await requireWorkspace(workspaceId);
    return rpc('finance_report', { p_workspace: workspaceId, p_start: start, p_end: end });
  }
  async function saveFinanceEntry(workspaceId, row, remove = false) {
    await requireWorkspace(workspaceId);
    const v = await rpc('save_finance_entry', {
      p_workspace: workspaceId, p_id: row.id, p_version: row.version, p_day: row.date,
      p_category: row.c, p_amount: row.value, p_cost: row.cost, p_note: row.note, p_remove: remove,
    });
    if (v !== row.version + 1) throw new OrdersApiError('ENTRY_CONFLICT', MESSAGES.ENTRY_CONFLICT);
    return v;
  }

  // ---- which post brought the order
  const orderSourceOptions = ({ workspaceId, keep = null }) => rpc('order_source_options', { p_workspace: workspaceId, p_keep: keep });
  const setOrderSource = ({ orderId, source, expectedVersion }) =>
    rpc('set_order_source', { p_order: orderId, p_expected_version: expectedVersion, p_source: source });
  async function postResults(workspaceId, start, end) {
    await requireWorkspace(workspaceId);
    return rpc('post_results', { p_workspace: workspaceId, p_start: start, p_end: end });
  }
  // Likes and comments, read live from Meta. {postId: {FB: {likes, comments, shares} | null, IG: ...}}
  async function postStats(workspaceId, postIds) {
    const { data, error } = await (await getClient()).functions.invoke('studio-api', { body: { action: 'post_stats', workspace_id: workspaceId, post_ids: postIds } });
    if (error || !data?.stats) throw new OrdersApiError('STATS_FAILED', 'Chưa đọc được lượt thích, bình luận từ Meta.');
    return data.stats;
  }

  const saveOrder = ({ workspaceId, order, expectedVersion = null }) =>
    rpc('save_order', { p_workspace: workspaceId, p_order: order, p_expected_version: expectedVersion ?? null });
  const confirmDeposit = ({ orderId, amount, expectedVersion }) =>
    rpc('confirm_deposit', { p_order: orderId, p_amount: amount, p_expected_version: expectedVersion });
  const setStep = ({ orderId, step, vnShip = null, expectedVersion }) =>
    rpc('set_step', { p_order: orderId, p_step: step, p_vn_ship: vnShip ?? null, p_expected_version: expectedVersion });
  const confirmSettlement = ({ orderId, amount, expectedVersion }) =>
    rpc('confirm_settlement', { p_order: orderId, p_amount: amount, p_expected_version: expectedVersion });
  const completeOrder = ({ orderId, expectedVersion }) =>
    rpc('complete_order', { p_order: orderId, p_expected_version: expectedVersion });
  const cancelOrder = ({ orderId, expectedVersion }) =>
    rpc('cancel_order', { p_order: orderId, p_expected_version: expectedVersion });
  const rotateCustomerLink = ({ orderId, expectedVersion }) =>
    rpc('rotate_customer_link', { p_order: orderId, p_expected_version: expectedVersion });
  const dismissReport = ({ reportId }) => rpc('dismiss_report', { p_report: reportId });
  const saveSettings = ({ workspaceId, settings }) =>
    rpc('save_settings', { p_workspace: workspaceId, p_settings: settings });
  const setFxOverride = ({ workspaceId, code, vndPerUnit }) =>
    rpc('set_fx_override', { p_workspace: workspaceId, p_code: code, p_vnd_per_unit: vndPerUnit });

  async function importLegacyOrders({ workspaceId, orders }) {
    const total = { inserted: 0, skipped: 0, skipped_reasons: [], warnings: [] };
    for (let i = 0; i < orders.length; i += IMPORT_CHUNK) {
      let r;
      try {
        r = await rpc('import_legacy_orders', { p_workspace: workspaceId, p_orders: orders.slice(i, i + IMPORT_CHUNK) });
      } catch (e) {
        const err = e instanceof OrdersApiError ? e : toApiError(e);
        const wrapped = new OrdersApiError(err.code, `${err.message} (đã nhập ${total.inserted}/${orders.length} đơn trước khi lỗi)`, err.detail);
        wrapped.chunkIndex = i / IMPORT_CHUNK;
        wrapped.partial = { ...total, skipped_reasons: [...total.skipped_reasons], warnings: [...total.warnings] };
        throw wrapped;
      }
      total.inserted += r?.inserted ?? 0;
      total.skipped += r?.skipped ?? 0;
      total.skipped_reasons.push(...(r?.skipped_reasons ?? []));
      total.warnings.push(...(r?.warnings ?? []));
    }
    return total;
  }

  // Image of an imported order -> bucket `studio-images` under `<workspace>/orders/<name>`. Returns the path.
  // The name is deterministic, so a re-run finds the file already there: that counts as success (no upsert,
  // the bucket policy only allows insert).
  async function uploadOrderImage({ workspaceId, name, bytes, contentType }) {
    if (!workspaceId || !/^[A-Za-z0-9._-]+$/.test(name || '')) throw new OrdersApiError('INVALID_PAYLOAD', MESSAGES.INVALID_PAYLOAD);
    const path = `${workspaceId}/orders/${name}`;
    const { error } = await (await getClient()).storage.from('studio-images').upload(path, bytes, { contentType, upsert: false });
    const text = `${error?.message ?? ''} ${error?.statusCode ?? ''} ${error?.error ?? ''}`;
    if (error && !/already exists|duplicate|409/i.test(text)) {
      // The bucket itself refused this file (size / mime): skipping the image is right. Anything else
      // (network, auth, 5xx) is retriable, so the caller must not import the order without its image.
      if (String(error.statusCode) === '413' || /exceeded the maximum|payload too large|mime type|not supported|unsupported|invalid.*(file type|format)/i.test(text)) {
        throw new OrdersApiError('IMAGE_REJECTED', 'Ảnh không được chấp nhận.', { message: error.message ?? null });
      }
      throw new OrdersApiError('UPLOAD_FAILED', 'Không tải được ảnh lên.', { message: error.message ?? null });
    }
    return path;
  }

  // Edge Function telegram-test (deployed with JWT verification; invoke sends the session JWT).
  async function telegramTest(workspaceId) {
    const { data, error } = await (await getClient()).functions.invoke('telegram-test', { body: { workspace_id: workspaceId } });
    if (error) {
      let msg;
      try { msg = (await error.context?.json?.())?.message; } catch { /* body not JSON */ }
      throw new OrdersApiError('TELEGRAM_TEST_FAILED', msg || 'Không gửi được tin thử.');
    }
    if (data && data.ok === false) throw new OrdersApiError('TELEGRAM_TEST_FAILED', data.message || 'Không gửi được tin thử.');
    return { ok: true };
  }

  // Quick entry: draft an order from pasted text and/or shrunk images. The server never saves anything.
  async function aiDraft({ workspaceId, text = '', images = [] }) {
    const { data, error } = await (await getClient()).functions.invoke('order-ai', { body: { workspace_id: workspaceId, text, images } });
    if (error) {
      let msg = null, status = null;
      try { status = error.context?.status ?? null; msg = (await error.context?.json?.())?.message ?? null; } catch { /* body not JSON */ }
      throw new OrdersApiError('AI_DRAFT_FAILED', msg || (status === 429 ? 'Hôm nay đã dùng hết lượt nhập nhanh bằng AI.' : 'Chưa nhập nhanh được. Thử lại hoặc nhập tay.'), { status });
    }
    if (!data || data.status !== 'ok' || !data.draft) throw new OrdersApiError('AI_DRAFT_FAILED', data?.message || 'AI chưa đọc được nội dung này.');
    return { draft: data.draft, missing: Array.isArray(data.missing) ? data.missing : [], tier: data.tier === 'paid' ? 'paid' : 'free', remaining: Number.isInteger(data.remaining) ? data.remaining : null };
  }

  // Realtime: orders of the active shop (all events) + new payment reports (RLS limits rows to owned shops).
  // Resolves to an unsubscribe function (idempotent). onChange({table, type, record}).
  async function subscribe(onChange) {
    const w = await requireWorkspace();
    const c = await getClient();
    let done = false;
    // Realtime applies RLS to postgres_changes once the tables are in the supabase_realtime publication
    // (migration 20261214000350); DELETE events are not RLS-filtered, but orders are never hard-deleted.
    // payment_reports has no workspace_id, so a user owning several shops also receives other shops'
    // reports: keep only those whose order belongs to the active workspace.
    const emit = (table) => (p) => onChange({ table, type: p.eventType, record: p.new ?? p.old ?? null });
    const belongs = async (orderId) => {
      if (!orderId) return false;
      if (knownOrderIds.has(orderId)) return true;
      try {
        const { count } = await query(c.from('orders').select('id', { count: 'exact', head: true })
          .eq('id', orderId).eq('workspace_id', w.id));
        if ((count ?? 0) > 0) { knownOrderIds.add(orderId); return true; }
      } catch { /* treat as foreign */ }
      return false;
    };
    const emitReport = (p) => {
      const rec = p.new ?? p.old ?? null;
      belongs(rec?.order_id).then((ok) => { if (ok && !done) emit('payment_reports')(p); }).catch(() => {});
    };
    const ch = c.channel(`orders-${w.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `workspace_id=eq.${w.id}` }, emit('orders'))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'payment_reports' }, emitReport)
      .subscribe();
    return () => { if (!done) { done = true; c.removeChannel(ch); } };
  }

  return {
    session, signOut, onSignedOut, listWorkspaces, activeWorkspace, setActiveWorkspace,
    listOrders, getOrder, todayCounts, listOrdersToCheck, aiDraft, subscribe, telegramTest,
    listOpenReports, getSettings, getFxData, latestActivity,
    orderSourceOptions, setOrderSource, postResults, postStats,
    financeReport, saveFinanceEntry, saveOrder, confirmDeposit, setStep, confirmSettlement, completeOrder, cancelOrder,
    rotateCustomerLink, dismissReport, saveSettings, setFxOverride, importLegacyOrders, uploadOrderImage,
    customerLinkUrl: (token, base) => customerLinkUrl(token, base, here()),
    shareMessage,
  };
}

// Default browser instance (lazy: nothing touches window or the network until a method is called).
const defaultApi = createOrdersApi();
export const {
  session, signOut, onSignedOut, listWorkspaces, activeWorkspace, setActiveWorkspace,
  listOrders, getOrder, todayCounts, listOrdersToCheck, aiDraft, subscribe, telegramTest,
  listOpenReports, getSettings, getFxData, latestActivity,
  orderSourceOptions, setOrderSource, postResults, postStats,
  financeReport, saveFinanceEntry, saveOrder, confirmDeposit, setStep, confirmSettlement, completeOrder, cancelOrder,
  rotateCustomerLink, dismissReport, saveSettings, setFxOverride, importLegacyOrders, uploadOrderImage,
} = defaultApi;
