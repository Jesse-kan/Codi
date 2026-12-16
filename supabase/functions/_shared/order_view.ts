// Customer-facing order view: strict whitelist builder + pure request handler.
// index.ts wires real dependencies; tests use fakes.
import { depositFor, MIN_DEPOSIT_PCT, settlementAmount, transferNote, vietQrPayload } from "./money.mjs";

export const NOT_FOUND_MESSAGE = "Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.";
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export type Kind = "deposit" | "settlement";
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export interface CustomerView {
  shopName: string;
  orderCode: string;
  customerName: string;
  items: { name: string; variant: string; qty: number; subtotalVnd: number; imageUrl: string | null }[];
  total: number;
  step: number;
  tracking: { leg: string; code: string; carrier: string }[];
  depositPct: number;
  paid: { deposit: number; settlement: number };
  vnShip: number | null;
  due: number;
  dueKind: Kind | null;
  qr: { payload: string; note: string } | null;
  policy: string;
  status: string;
  reportOpen: boolean;
}

export interface Deps {
  db: {
    findOrderByToken(token: string): Promise<{ order: Row; settings: Row | null } | null>;
    loadChildren(orderId: string): Promise<{ items: Row[]; tracking: Row[]; payments: Row[]; openReports: Row[] }>;
    /**
     * Calls the locked RPC customer_report_transfer; true only when a row was actually inserted.
     * Throws Error(message = SQL code): PAYMENT_EXISTS, ORDER_NOT_OPEN, NOT_FOUND, ...
     */
    insertOpenReport(r: { orderId: string; kind: Kind; amount: number }): Promise<boolean>;
    /**
     * Calls the locked RPC customer_choose_deposit; returns the current order row (unchanged row for a same-pct no-op).
     * Throws Error(message = SQL code): INVALID_PCT, DEPOSIT_EXISTS, DEPOSIT_REPORT_OPEN, ORDER_NOT_OPEN, NOT_FOUND.
     */
    setDepositPct(orderId: string, pct: number): Promise<Row>;
    signImageUrls(paths: string[]): Promise<Record<string, string>>;
  };
  telegram: { send(chatId: string, text: string): Promise<{ ok: boolean; status: number }> };
  log(event: string, data: Record<string, unknown>): void;
}

export interface Result { status: number; body: unknown }

const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const str = (v: unknown) => (v == null ? "" : String(v));

/** Compute what the customer owes next. */
function computeDue(order: Row, payments: Row[], settings: Row | null) {
  const total = num(order.sale_price);
  const pct = Number.isInteger(order.deposit_pct) ? order.deposit_pct : (settings?.default_deposit_pct ?? 50);
  const paidOf = (k: Kind) => payments.filter((p) => p.kind === k).reduce((s, p) => s + num(p.amount), 0);
  const hasDeposit = payments.some((p) => p.kind === "deposit");
  const hasSettlement = payments.some((p) => p.kind === "settlement");
  const paid = { deposit: paidOf("deposit"), settlement: paidOf("settlement") };
  let due = 0;
  let dueKind: Kind | null = null;
  if (order.status === "pending" || order.status === "deposited") {
    if (!hasDeposit) {
      due = depositFor(total, pct);
      dueKind = "deposit";
    } else if (!hasSettlement && order.vn_ship != null && num(order.tracking_step) >= 4) {
      due = settlementAmount({ salePrice: total, depositPaid: paid.deposit, vnShip: num(order.vn_ship) });
      dueKind = "settlement";
    }
  }
  if (due <= 0) { due = 0; dueKind = null; }
  return { total, pct, paid, due, dueKind };
}

/**
 * Strict whitelist: builds a fresh object with exactly the listed keys; never spreads a DB row.
 * items[] may carry `signed_url` (set by the handler after signing); otherwise imageUrl is null.
 */
export function toCustomerView(
  order: Row, items: Row[], tracking: Row[], payments: Row[], settings: Row | null, openReports: Row[],
): CustomerView {
  const { total, pct, paid, due, dueKind } = computeDue(order, payments, settings);
  let qr: CustomerView["qr"] = null;
  if (dueKind && due > 0 && settings?.bank_id && settings?.bank_number) {
    const note = transferNote(order.order_code, order.customer_name, dueKind === "settlement" ? "TT" : "COC");
    const payload = vietQrPayload({ bankId: settings.bank_id, accountNumber: settings.bank_number, amount: due, note });
    if (payload) qr = { payload, note };
  }
  return {
    shopName: str(settings?.shop_name),
    orderCode: str(order.order_code),
    customerName: str(order.customer_name),
    items: items.map((i) => ({
      name: str(i.name), variant: str(i.variant), qty: num(i.qty), subtotalVnd: num(i.subtotal_vnd),
      imageUrl: i.signed_url ? String(i.signed_url) : null,
    })),
    total,
    step: num(order.tracking_step),
    tracking: tracking.map((t) => ({ leg: str(t.leg), code: str(t.code), carrier: str(t.carrier) })),
    depositPct: pct,
    paid,
    vnShip: order.vn_ship == null ? null : num(order.vn_ship),
    due,
    dueKind,
    qr,
    policy: str(order.policy ?? settings?.deposit_policy),
    status: str(order.status),
    reportOpen: dueKind !== null && openReports.some((r) => r.kind === dueKind),
  };
}

const SEGMENT = "[A-Za-z0-9_-][A-Za-z0-9._-]*";

/** True only for `<workspaceId>/<one or more clean segments>`: no empty, `.`, `..` or backslash segments.
 *  Mirrors the SQL rule in migration 20261214000410 (_replace_children). */
export function isOwnImagePath(path: unknown, workspaceId: string): path is string {
  if (typeof path !== "string" || typeof workspaceId !== "string") return false;
  const ws = workspaceId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${ws}/(?:${SEGMENT}/)*${SEGMENT}$`).test(path);
}

const CLOSED_MESSAGE = "Đơn này đã đóng, không thể thay đổi";
const errCode = (e: unknown) => (e instanceof Error ? e.message : "");
const notFound = (): Result => ({ status: 404, body: { message: NOT_FOUND_MESSAGE } });
const bad = (): Result => ({ status: 400, body: { message: "Yêu cầu không hợp lệ" } });

export function formatVnd(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "đ";
}

async function buildView(deps: Deps, order: Row, settings: Row | null, extraOpen: Row[] = []) {
  const ch = await deps.db.loadChildren(order.id);
  // Only this workspace's own storage paths are ever signed; foreign paths are dropped silently.
  const ok = (p: unknown): p is string => isOwnImagePath(p, String(order.workspace_id));
  const paths = ch.items.map((i) => i.image_path).filter(ok);
  const urls = paths.length ? await deps.db.signImageUrls(paths) : {};
  const items = ch.items.map((i) => ({ ...i, signed_url: ok(i.image_path) ? urls[i.image_path] ?? null : null }));
  const open = [...ch.openReports, ...extraOpen];
  return { view: toCustomerView(order, items, ch.tracking, ch.payments, settings, open), ch };
}

export async function handleOrderLink(
  req: { action?: unknown; token?: unknown; pct?: unknown }, deps: Deps,
): Promise<Result> {
  const { action, token } = req;
  if (action !== "view" && action !== "choose_deposit" && action !== "report_transfer") return bad();
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return notFound();
  const found = await deps.db.findOrderByToken(token);
  if (!found) return notFound();
  const { order, settings } = found;

  if (action === "view") {
    return { status: 200, body: (await buildView(deps, order, settings)).view };
  }

  if (action === "choose_deposit") {
    const pct = req.pct;
    if (typeof pct !== "number" || !Number.isInteger(pct) || pct < MIN_DEPOSIT_PCT || pct > 100) {
      return { status: 400, body: { message: "Mức cọc không hợp lệ" } };
    }
    let updated: Row;
    try {
      updated = await deps.db.setDepositPct(order.id, pct);
    } catch (e) {
      const m = errCode(e);
      if (m === "DEPOSIT_EXISTS") return { status: 409, body: { message: "Shop đã nhận cọc, không đổi được mức cọc" } };
      if (m === "DEPOSIT_REPORT_OPEN") {
        return { status: 409, body: { message: "Bạn đã báo chuyển khoản, nhờ shop xác nhận trước khi đổi mức cọc" } };
      }
      if (m === "ORDER_NOT_OPEN") return { status: 409, body: { message: CLOSED_MESSAGE } };
      if (m === "INVALID_PCT") return { status: 400, body: { message: "Mức cọc không hợp lệ" } };
      throw e;
    }
    return { status: 200, body: (await buildView(deps, updated, settings)).view };
  }

  // report_transfer
  const before = await buildView(deps, order, settings);
  const { dueKind, due } = before.view;
  if (!dueKind) return { status: 409, body: { message: "Đơn này chưa cần thanh toán" } };
  let inserted: boolean;
  try {
    inserted = await deps.db.insertOpenReport({ orderId: order.id, kind: dueKind, amount: due });
  } catch (e) {
    const m = errCode(e);
    if (m === "ORDER_NOT_OPEN") return { status: 409, body: { message: CLOSED_MESSAGE } };
    if (m === "PAYMENT_EXISTS") {
      // owner confirmed in the meantime: show the fresh state, no report, no Telegram
      const fresh = await deps.db.findOrderByToken(token);
      if (!fresh) return notFound();
      return { status: 200, body: (await buildView(deps, fresh.order, fresh.settings)).view };
    }
    throw e;
  }
  if (inserted) {
    const chatId = settings?.telegram_chat_id;
    if (typeof chatId === "string" && chatId.trim() !== "") {
      const text = `🔔 ${str(order.customer_name)} báo đã chuyển ${formatVnd(due)} cho đơn ${str(order.order_code)} (${dueKind === "deposit" ? "cọc" : "tất toán"})`;
      try {
        const r = await deps.telegram.send(chatId, text);
        if (!r.ok) deps.log("telegram_failed", { status: r.status });
      } catch {
        deps.log("telegram_failed", { status: 0 });
      }
    }
  }
  const view: CustomerView = { ...before.view, reportOpen: true };
  return { status: 200, body: view };
}
