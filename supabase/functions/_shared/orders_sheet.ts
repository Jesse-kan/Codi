// Pure mapper: new order tables -> one Google Sheets row (Codi_Orders layout). No I/O, no tokens.
import { depositFor, transferNote } from "./money.mjs";

// First 18 are the Apps Script header in index.html GAS_SCRIPT_CODE, verbatim and in order.
export const SHEET_HEADERS = [
  "Mã đơn", "Ngày tạo", "Khách hàng", "SĐT", "Tiền tệ", "Tỷ giá",
  "Danh sách sản phẩm", "Số lượng món", "Tổng tiền hàng", "Tỷ lệ cọc %",
  "Tiền cọc", "Phí ship VN", "Còn lại", "Lợi nhuận",
  "Trạng thái", "Tiến độ", "Nội dung CK", "Ghi chú",
  "Mã vận đơn", "Người cập nhật cuối",
] as const;

const STATUS_LABELS: Record<string, string> = {
  pending: "Chờ cọc", deposited: "Đã cọc", completed: "Hoàn tất", cancelled: "Đã hủy",
};
const TRACKING_LABELS: Record<number, string> = {
  1: "Đã xác nhận", 2: "Đang chuẩn bị / Đặt hàng", 3: "Đang giao / Vận chuyển", 4: "Đã sẵn sàng / Về kho",
};
const LEG_ORDER = ["cn", "intl", "vn"];

type Nul<T> = T | null | undefined;
export interface OrderRow {
  id: string; order_code: Nul<string>; customer_name?: Nul<string>; customer_phone?: Nul<string>;
  notes?: Nul<string>; currency?: Nul<string>; exchange_rate?: Nul<number | string>;
  sale_price?: Nul<number | string>; profit?: Nul<number | string>; deposit_pct?: Nul<number>;
  vn_ship?: Nul<number | string>; status?: Nul<string>; tracking_step?: Nul<number>;
  created_at?: Nul<string>; updated_at?: Nul<string>; updated_by?: Nul<string>;
}
export interface ItemRow { position?: Nul<number>; name?: Nul<string>; variant?: Nul<string>; qty?: Nul<number> }
export interface TrackingRow { leg: string; code?: Nul<string> }
export interface PaymentRow { kind: string; amount: number | string }
export type SheetRow = Record<(typeof SHEET_HEADERS)[number], string | number>;

// Spreadsheet formula injection guard: a leading = + - @ (or tab/CR) would be evaluated, so prefix a quote.
export function safeText(v: Nul<string>): string {
  const t = v ?? "";
  return /^[\t\r]/.test(t) || /^\s*[=+\-@]/.test(t) ? `'${t}` : t;
}

const num = (v: unknown) => Number(v) || 0;

// 'YYYY-MM-DD HH:mm' in Asia/Ho_Chi_Minh (fixed UTC+7, no DST). '' for missing/invalid input.
export function formatVnDateTime(iso: Nul<string>): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t + 7 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function mapOrderRow(
  o: OrderRow, items: ItemRow[], tracking: TrackingRow[], payments: PaymentRow[], updaterEmail: Nul<string>,
): SheetRow {
  const sale = num(o.sale_price);
  const pct = num(o.deposit_pct) || 50;
  const paidDeposit = payments.find((p) => p.kind === "deposit");
  const settled = payments.some((p) => p.kind === "settlement");
  const deposit = paidDeposit ? num(paidDeposit.amount) : sale > 0 ? depositFor(sale, pct) : 0;
  const sorted = [...items].sort((a, b) => num(a.position) - num(b.position));
  const detail = sorted.map((it) => `${it.name ?? ""}${it.variant ? ` (${it.variant})` : ""} x${it.qty ?? 1}`).join(" | ");
  const codes = [...tracking]
    .filter((t) => t.code)
    .sort((a, b) => LEG_ORDER.indexOf(a.leg) - LEG_ORDER.indexOf(b.leg) || String(a.code).localeCompare(String(b.code)))
    .map((t) => t.code as string)
    .join(" | ");
  const step = num(o.tracking_step);
  return {
    "Mã đơn": o.order_code ?? "",
    "Ngày tạo": formatVnDateTime(o.created_at),
    "Khách hàng": safeText(o.customer_name) || "Khách lẻ",
    "SĐT": o.customer_phone ?? "",
    "Tiền tệ": o.currency || "VND",
    "Tỷ giá": num(o.exchange_rate) || 1,
    "Danh sách sản phẩm": safeText(detail),
    "Số lượng món": sorted.length,
    "Tổng tiền hàng": sale,
    "Tỷ lệ cọc %": pct,
    "Tiền cọc": deposit,
    "Phí ship VN": num(o.vn_ship),
    "Còn lại": settled ? 0 : Math.max(0, sale - deposit),
    "Lợi nhuận": num(o.profit),
    "Trạng thái": STATUS_LABELS[o.status ?? ""] ?? "Chờ cọc",
    "Tiến độ": TRACKING_LABELS[step] ? `Bước ${step}/4: ${TRACKING_LABELS[step]}` : "Chưa bắt đầu",
    "Nội dung CK": transferNote(o.order_code ?? "", o.customer_name ?? "", "COC"),
    "Ghi chú": safeText(o.notes),
    "Mã vận đơn": safeText(codes),
    "Người cập nhật cuối": safeText(updaterEmail),
  };
}
