import { assertEquals } from "jsr:@std/assert@1";
import { formatVnDateTime, mapOrderRow, safeText, SHEET_HEADERS } from "./orders_sheet.ts";

Deno.test("headers: exact 18 Codi_Orders columns in order, plus 2", () => {
  assertEquals(SHEET_HEADERS, [
    "Mã đơn", "Ngày tạo", "Khách hàng", "SĐT", "Tiền tệ", "Tỷ giá",
    "Danh sách sản phẩm", "Số lượng món", "Tổng tiền hàng", "Tỷ lệ cọc %",
    "Tiền cọc", "Phí ship VN", "Còn lại", "Lợi nhuận",
    "Trạng thái", "Tiến độ", "Nội dung CK", "Ghi chú",
    "Mã vận đơn", "Người cập nhật cuối",
  ]);
});

Deno.test("formatVnDateTime: UTC+7, crosses the UTC day boundary", () => {
  assertEquals(formatVnDateTime("2026-12-14T17:30:00.000Z"), "2026-12-15 00:30");
  assertEquals(formatVnDateTime("2026-12-14T16:59:59Z"), "2026-12-14 23:59");
  assertEquals(formatVnDateTime("2026-12-31T20:00:00+00:00"), "2027-01-01 03:00");
  assertEquals(formatVnDateTime("2026-12-14T10:00:00.123456+00:00"), "2026-12-14 17:00");
  assertEquals(formatVnDateTime(null), "");
  assertEquals(formatVnDateTime("garbage"), "");
});

const order = {
  id: "o1", order_code: "CD-001", customer_name: "Nguyễn An", customer_phone: "0901234567",
  notes: "Giao giờ hành chính", currency: "CNY", exchange_rate: 3650, sale_price: 1230001,
  profit: 200000, deposit_pct: 50, vn_ship: 30000, status: "completed", tracking_step: 4,
  created_at: "2026-12-14T17:30:00+00:00", updated_at: "2026-12-15T01:00:00.5+00:00", updated_by: "u1",
};
const items = [
  { order_id: "o1", position: 1, name: "Áo", variant: null, qty: 1 },
  { order_id: "o1", position: 0, name: "Giày", variant: "42", qty: 2 },
];
const tracking = [
  { order_id: "o1", leg: "vn", code: "VN3" },
  { order_id: "o1", leg: "cn", code: "CN1" },
  { order_id: "o1", leg: "intl", code: "IN2" },
  { order_id: "o1", leg: "intl", code: "" },
];
const payments = [
  { order_id: "o1", kind: "deposit", amount: 615001 },
  { order_id: "o1", kind: "settlement", amount: 645000 },
];

Deno.test("mapOrderRow: paid, deposited, completed order", () => {
  const r = mapOrderRow(order, items, tracking, payments, "chu@shop.vn");
  assertEquals(r["Mã đơn"], "CD-001");
  assertEquals(r["Ngày tạo"], "2026-12-15 00:30");
  assertEquals(r["Khách hàng"], "Nguyễn An");
  assertEquals(r["SĐT"], "0901234567");
  assertEquals(r["Tiền tệ"], "CNY");
  assertEquals(r["Tỷ giá"], 3650);
  assertEquals(r["Danh sách sản phẩm"], "Giày (42) x2 | Áo x1");
  assertEquals(r["Số lượng món"], 2);
  assertEquals(r["Tổng tiền hàng"], 1230001);
  assertEquals(r["Tỷ lệ cọc %"], 50);
  assertEquals(r["Tiền cọc"], 615001);
  assertEquals(r["Phí ship VN"], 30000);
  assertEquals(r["Còn lại"], 0);
  assertEquals(r["Lợi nhuận"], 200000);
  assertEquals(r["Trạng thái"], "Hoàn tất");
  assertEquals(r["Tiến độ"], "Bước 4/4: Đã sẵn sàng / Về kho");
  assertEquals(r["Nội dung CK"], "COC CD-001 NGUYEN AN");
  assertEquals(r["Ghi chú"], "Giao giờ hành chính");
  assertEquals(r["Mã vận đơn"], "CN1 | IN2 | VN3");
  assertEquals(r["Người cập nhật cuối"], "chu@shop.vn");
  assertEquals(Object.keys(r), [...SHEET_HEADERS]);
  assertEquals(JSON.stringify(r).includes("token"), false);
});

Deno.test("mapOrderRow: deposited only, remaining = total - deposit", () => {
  const r = mapOrderRow({ ...order, status: "deposited", tracking_step: 2 }, items, [], [payments[0]], "");
  assertEquals(r["Còn lại"], 1230001 - 615001);
  assertEquals(r["Trạng thái"], "Đã cọc");
  assertEquals(r["Tiến độ"], "Bước 2/4: Đang chuẩn bị / Đặt hàng");
  assertEquals(r["Mã vận đơn"], "");
  assertEquals(r["Người cập nhật cuối"], "");
});

Deno.test("mapOrderRow: pending order with odd/missing fields uses safe defaults", () => {
  const r = mapOrderRow(
    { id: "o2", order_code: "CD-002", status: "pending", tracking_step: 0, sale_price: 1230001, deposit_pct: 50,
      customer_name: null, customer_phone: null, notes: null, currency: null, exchange_rate: null,
      profit: null, vn_ship: null, created_at: null },
    [], [], [], null,
  );
  assertEquals(r["Khách hàng"], "Khách lẻ");
  assertEquals(r["Tiền tệ"], "VND");
  assertEquals(r["Tỷ giá"], 1);
  assertEquals(r["Tiền cọc"], 615001); // ceil(total/2): never below 50%
  assertEquals(r["Còn lại"], 615000);
  assertEquals(r["Trạng thái"], "Chờ cọc");
  assertEquals(r["Tiến độ"], "Chưa bắt đầu");
  assertEquals(r["Ngày tạo"], "");
  assertEquals(r["Lợi nhuận"], 0);
  assertEquals(r["Người cập nhật cuối"], "");
});

Deno.test("formula injection: free text gets a leading quote, ids/numbers/dates untouched", () => {
  assertEquals(safeText("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assertEquals(safeText("  +1"), "'  +1");
  assertEquals(safeText("-2"), "'-2");
  assertEquals(safeText("@x"), "'@x");
  assertEquals(safeText("\tfoo"), "'\tfoo");
  assertEquals(safeText("\rfoo"), "'\rfoo");
  assertEquals(safeText("An = B"), "An = B");
  const r = mapOrderRow(
    { ...order, order_code: "CD-001", customer_name: "=cmd", notes: "+x" },
    [{ position: 0, name: "=SUM(A1)", qty: 1 }], [{ leg: "cn", code: "-9" }], [], "@evil.vn",
  );
  assertEquals(r["Khách hàng"], "'=cmd");
  assertEquals(r["Ghi chú"], "'+x");
  assertEquals(r["Danh sách sản phẩm"], "'=SUM(A1) x1");
  assertEquals(r["Mã vận đơn"], "'-9");
  assertEquals(r["Người cập nhật cuối"], "'@evil.vn");
  assertEquals(r["Mã đơn"], "CD-001");
  assertEquals(r["Ngày tạo"], "2026-12-15 00:30");
});
