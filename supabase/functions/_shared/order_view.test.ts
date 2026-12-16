import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { handleOrderLink, isOwnImagePath, toCustomerView, NOT_FOUND_MESSAGE } from "./order_view.ts";
import type { Deps } from "./order_view.ts";

const T1 = "A".repeat(43);
const T2 = "B".repeat(43);
const UNKNOWN = "C".repeat(43);

function baseOrder(over: Record<string, unknown> = {}) {
  return {
    id: "o1", workspace_id: "w1", order_code: "CD001", customer_name: "Lan",
    customer_phone: "0901234567", notes: "NOTE-SECRET", profit: 777777, exchange_rate: 3456.789,
    sale_price: 1230000, deposit_pct: 50, vn_ship: null, status: "pending", tracking_step: 0,
    version: 1, customer_token: T1, policy: null, ...over,
  };
}
const settings1 = {
  workspace_id: "w1", shop_name: "Shop Một", bank_id: "VCB", bank_number: "0011223344",
  bank_owner: "NGUYEN VAN A", deposit_policy: "Cọc tối thiểu 50%", default_deposit_pct: 50, telegram_chat_id: "chat-1",
};
const items = [{ name: "Áo", variant: "M", qty: 1, unit_price: 98765.4321, subtotal_vnd: 1230000, image_path: "w1/img.jpg", position: 0 }];
const tracking = [{ leg: "cn", code: "SF123", carrier: "SF", note: "TRACK-NOTE" }];

type Row = ReturnType<typeof baseOrder>;
function fake(opts: { orders?: Row[]; settings?: Record<string, Record<string, unknown>>; payments?: Record<string, unknown>[]; tgOk?: boolean; raceOwnerConfirm?: boolean; items?: Record<string, unknown>[] } = {}) {
  const orders = opts.orders ?? [baseOrder()];
  const settings: Record<string, Record<string, unknown>> = opts.settings ?? { w1: settings1 };
  const payments = opts.payments ?? [];
  const reports: { order_id: string; kind: string; amount: number }[] = [];
  const sent: { chatId: string; text: string }[] = [];
  const logs: { event: string; data: unknown }[] = [];
  const activity: Record<string, unknown>[] = [];
  let queries = 0;
  const deps: Deps = {
    db: {
      findOrderByToken: async (token) => {
        queries++;
        const o = orders.find((x) => x.customer_token === token);
        return o ? { order: o, settings: settings[o.workspace_id as string] ?? null } : null;
      },
      loadChildren: async (id) => ({
        items: opts.items ?? items, tracking,
        payments: payments.filter((p) => p.order_id === id),
        openReports: reports.filter((r) => r.order_id === id).map((r) => ({ kind: r.kind })),
      }),
      insertOpenReport: async (r) => {
        const o = orders.find((x) => x.id === r.orderId)!;
        if (opts.raceOwnerConfirm) { // owner confirms between the customer's read and the RPC
          payments.push({ order_id: o.id, kind: r.kind, amount: r.amount });
          o.status = "deposited";
        }
        if (o.status === "cancelled" || o.status === "completed") throw new Error("ORDER_NOT_OPEN");
        if (payments.some((p) => p.order_id === o.id && p.kind === r.kind)) throw new Error("PAYMENT_EXISTS");
        if (reports.some((x) => x.order_id === r.orderId && x.kind === r.kind)) return false;
        reports.push({ order_id: r.orderId, kind: r.kind, amount: r.amount });
        return true;
      },
      setDepositPct: async (id, pct) => {
        const o = orders.find((x) => x.id === id)!;
        if (payments.some((p) => p.order_id === id && p.kind === "deposit")) throw new Error("DEPOSIT_EXISTS");
        if (o.status !== "pending") throw new Error("ORDER_NOT_OPEN");
        if (reports.some((r) => r.order_id === id && r.kind === "deposit")) throw new Error("DEPOSIT_REPORT_OPEN");
        if (o.deposit_pct === pct) return o;
        o.deposit_pct = pct; o.version += 1;
        activity.push({ actor: null, actor_label: "Khách", action: "deposit_pct_chosen", detail: { pct } });
        return o;
      },
      signImageUrls: async (paths) => Object.fromEntries(paths.map((p) => [p, `https://signed.example/${p}?t=1`])),
    },
    telegram: {
      send: async (chatId, text) => {
        sent.push({ chatId, text });
        return opts.tgOk === false ? { ok: false, status: 403 } : { ok: true, status: 200 };
      },
    },
    log: (event, data) => logs.push({ event, data }),
  };
  return { deps, reports, sent, logs, activity, orders, queries: () => queries };
}

const KEYS = ["shopName", "orderCode", "customerName", "items", "total", "step", "tracking", "depositPct", "paid", "vnShip",
  "due", "dueKind", "qr", "policy", "status", "reportOpen"].sort();

Deno.test("view has exactly the whitelisted keys and leaks nothing", () => {
  const view = toCustomerView(baseOrder(), items.map((i) => ({ ...i, signed_url: "https://s/x" })), tracking, [], settings1, []);
  assertEquals(Object.keys(view).sort(), KEYS);
  assertEquals(Object.keys(view.items[0]).sort(), ["imageUrl", "name", "qty", "subtotalVnd", "variant"]);
  assertEquals(Object.keys(view.tracking[0]).sort(), ["carrier", "code", "leg"]);
  assertEquals(Object.keys(view.paid).sort(), ["deposit", "settlement"]);
  const json = JSON.stringify(view);
  for (const secret of ["NOTE-SECRET", "777777", "3456.789", "0901234567", "98765", "TRACK-NOTE", "NGUYEN VAN A"]) {
    assert(!json.includes(secret), `leaked ${secret}`);
  }
  // bank number only inside the QR payload
  assert(!JSON.stringify({ ...view, qr: null }).includes("0011223344"));
  assert(view.qr && view.qr.payload.includes("0011223344"));
});

Deno.test("step 4 + deposit 615000 + vn_ship 30000 -> settlement 645000", () => {
  const view = toCustomerView(baseOrder({ status: "deposited", tracking_step: 4, vn_ship: 30000 }), items, tracking,
    [{ kind: "deposit", amount: 615000 }], settings1, []);
  assertEquals(view.due, 645000);
  assertEquals(view.dueKind, "settlement");
  assertEquals(view.paid, { deposit: 615000, settlement: 0 });
  assert(view.qr);
});

Deno.test("waiting for vn_ship / fully paid / cancelled / completed -> no due, no qr", () => {
  const wait = toCustomerView(baseOrder({ status: "deposited", tracking_step: 4, vn_ship: null }), items, tracking, [{ kind: "deposit", amount: 615000 }], settings1, []);
  assertEquals([wait.due, wait.dueKind, wait.qr], [0, null, null]);
  const paid = toCustomerView(baseOrder({ status: "deposited", tracking_step: 4, vn_ship: 30000 }), items, tracking,
    [{ kind: "deposit", amount: 615000 }, { kind: "settlement", amount: 645000 }], settings1, []);
  assertEquals([paid.due, paid.dueKind, paid.qr], [0, null, null]);
  for (const status of ["cancelled", "completed"]) {
    const v = toCustomerView(baseOrder({ status }), items, tracking, [], settings1, []);
    assertEquals([v.due, v.dueKind, v.qr], [0, null, null]);
  }
});

Deno.test("no bank fields -> qr null but due kept", () => {
  const v = toCustomerView(baseOrder(), items, tracking, [], { ...settings1, bank_id: null }, []);
  assertEquals(v.qr, null);
  assertEquals(v.due, 615000);
});

Deno.test("odd total 1230001 at 50% -> 615001", () => {
  const v = toCustomerView(baseOrder({ sale_price: 1230001 }), items, tracking, [], settings1, []);
  assertEquals(v.due, 615001);
  assertEquals(v.dueKind, "deposit");
});

Deno.test("reportOpen reflects open report for current dueKind only", () => {
  const settle = baseOrder({ status: "deposited", tracking_step: 4, vn_ship: 30000 });
  const pay = [{ kind: "deposit", amount: 615000 }];
  assertEquals(toCustomerView(settle, items, tracking, pay, settings1, [{ kind: "deposit" }]).reportOpen, false);
  assertEquals(toCustomerView(settle, items, tracking, pay, settings1, [{ kind: "settlement" }]).reportOpen, true);
});

Deno.test("Review Focus 2: malformed, unknown and rotated tokens give identical 404", async () => {
  const f = fake({ orders: [baseOrder({ customer_token: T2 })] }); // T1 was rotated away
  const a = await handleOrderLink({ action: "view", token: "short" }, f.deps);
  const b = await handleOrderLink({ action: "view", token: UNKNOWN }, f.deps);
  const c = await handleOrderLink({ action: "view", token: T1 }, f.deps);
  const d = await handleOrderLink({ action: "report_transfer", token: UNKNOWN }, f.deps);
  const e = await handleOrderLink({ action: "view", token: 123 as unknown as string }, f.deps);
  for (const r of [a, b, c, d, e]) {
    assertEquals(r.status, 404);
    assertEquals(r.body, { message: NOT_FOUND_MESSAGE });
  }
  assertEquals(NOT_FOUND_MESSAGE, "Link không còn hiệu lực. Vui lòng nhắn shop để nhận link mới.");
  assertEquals(f.queries(), 3, "malformed tokens must not query");
  const ok = await handleOrderLink({ action: "view", token: T2 }, f.deps);
  assertEquals(ok.status, 200);
});

Deno.test("unknown action -> 400 generic regardless of token validity", async () => {
  const f = fake();
  const a = await handleOrderLink({ action: "nope", token: T1 }, f.deps);
  const b = await handleOrderLink({ action: "nope", token: "x" }, f.deps);
  assertEquals(a.status, 400);
  assertEquals(a, b);
});

Deno.test("view signs image urls", async () => {
  const f = fake();
  const r = await handleOrderLink({ action: "view", token: T1 }, f.deps);
  assertEquals((r.body as { items: { imageUrl: string }[] }).items[0].imageUrl, "https://signed.example/w1/img.jpg?t=1");
});

Deno.test("two shops: telegram goes to the order's own shop chat only", async () => {
  const f = fake({
    orders: [baseOrder(), baseOrder({ id: "o2", workspace_id: "w2", customer_token: T2, order_code: "CD002" })],
    settings: { w1: settings1, w2: { ...settings1, workspace_id: "w2", telegram_chat_id: "chat-2" } },
  });
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 200);
  assertEquals(f.sent.length, 1);
  assertEquals(f.sent[0].chatId, "chat-1");
  assertEquals(f.sent[0].text, "🔔 Lan báo đã chuyển 615.000đ cho đơn CD001 (cọc)");
});

Deno.test("settlement report text says tất toán", async () => {
  const f = fake({
    orders: [baseOrder({ status: "deposited", tracking_step: 4, vn_ship: 30000 })],
    payments: [{ order_id: "o1", kind: "deposit", amount: 615000 }],
  });
  await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(f.sent[0].text, "🔔 Lan báo đã chuyển 645.000đ cho đơn CD001 (tất toán)");
});

Deno.test("no chat id -> telegram not called, report saved, no fallback", async () => {
  const f = fake({ settings: { w1: { ...settings1, telegram_chat_id: null } } });
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 200);
  assertEquals(f.sent.length, 0);
  assertEquals(f.reports.length, 1);
  assertEquals((r.body as { reportOpen: boolean }).reportOpen, true);
});

Deno.test("Review Focus 4: double report_transfer -> one insert, one telegram", async () => {
  const f = fake();
  const a = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  const b = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals(f.reports.length, 1);
  assertEquals(f.sent.length, 1);
  assertEquals(f.reports[0], { order_id: "o1", kind: "deposit", amount: 615000 });
  assertEquals((b.body as { reportOpen: boolean }).reportOpen, true);
});

Deno.test("report_transfer with nothing due -> 409", async () => {
  const f = fake({ orders: [baseOrder({ status: "cancelled" })] });
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 409);
  assertEquals(r.body, { message: "Đơn này chưa cần thanh toán" });
  assertEquals(f.reports.length, 0);
});

Deno.test("telegram failure -> 200, reportOpen, logged without secrets", async () => {
  const f = fake({ tgOk: false });
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 200);
  assertEquals((r.body as { reportOpen: boolean }).reportOpen, true);
  assertEquals(f.logs, [{ event: "telegram_failed", data: { status: 403 } }]);
  const dump = JSON.stringify(f.logs);
  for (const s of ["chat-1", "Lan", "CD001", T1]) assert(!dump.includes(s));
});

Deno.test("telegram throwing is also swallowed", async () => {
  const f = fake();
  f.deps.telegram.send = async () => { throw new Error("boom chat-1"); };
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 200);
  assert(!JSON.stringify(f.logs).includes("chat-1"));
  assertEquals(f.logs[0].event, "telegram_failed");
});

Deno.test("choose_deposit validation", async () => {
  const f = fake();
  for (const pct of [9, 0, 101, 70.5, "70", null, undefined, NaN]) {
    const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: pct as number }, f.deps);
    assertEquals(r.status, 400);
    assertEquals(r.body, { message: "Mức cọc không hợp lệ" });
  }
  assertEquals(f.orders[0].version, 1);
});

Deno.test("choose_deposit 70 -> due changes, version bumped, activity written", async () => {
  const f = fake();
  const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: 70 }, f.deps);
  assertEquals(r.status, 200);
  const v = r.body as { due: number; depositPct: number };
  assertEquals(v.depositPct, 70);
  assertEquals(v.due, 861000);
  assertEquals(f.orders[0].version, 2);
  assertEquals(f.activity, [{ actor: null, actor_label: "Khách", action: "deposit_pct_chosen", detail: { pct: 70 } }]);
  assertNotEquals(v.due, 615000);
});

Deno.test("choose_deposit refused once a deposit exists, or status not pending", async () => {
  const f = fake({ orders: [baseOrder({ status: "deposited" })], payments: [{ order_id: "o1", kind: "deposit", amount: 615000 }] });
  const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: 70 }, f.deps);
  assertEquals(r.status, 409);
  assertEquals(r.body, { message: "Shop đã nhận cọc, không đổi được mức cọc" });
  assertEquals(f.orders[0].version, 1);
  const g = fake({ orders: [baseOrder({ status: "cancelled" })] });
  assertEquals((await handleOrderLink({ action: "choose_deposit", token: T1, pct: 70 }, g.deps)).status, 409);
});

Deno.test("choose_deposit with the same pct is a no-op (no version bump, no activity)", async () => {
  const f = fake();
  const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: 50 }, f.deps);
  assertEquals(r.status, 200);
  assertEquals(f.orders[0].version, 1);
  assertEquals(f.activity.length, 0);
});

Deno.test("open deposit report blocks choose_deposit with its own message", async () => {
  const f = fake();
  await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: 80 }, f.deps);
  assertEquals(r.status, 409);
  assertEquals(r.body, { message: "Bạn đã báo chuyển khoản, nhờ shop xác nhận trước khi đổi mức cọc" });
  assertEquals(f.orders[0].deposit_pct, 50);
});

Deno.test("choose_deposit on a closed order -> ORDER_NOT_OPEN message", async () => {
  const f = fake({ orders: [baseOrder({ status: "completed" })] });
  const r = await handleOrderLink({ action: "choose_deposit", token: T1, pct: 80 }, f.deps);
  assertEquals([r.status, r.body], [409, { message: "Đơn này đã đóng, không thể thay đổi" }]);
});

Deno.test("report_transfer when the owner confirmed first -> 200 fresh view, no report, no telegram", async () => {
  const f = fake({ raceOwnerConfirm: true });
  const r = await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(r.status, 200);
  const v = r.body as { reportOpen: boolean; paid: { deposit: number } };
  assertEquals(v.reportOpen, false);
  assertEquals(v.paid.deposit, 615000);
  assertEquals([f.reports.length, f.sent.length], [0, 0]);
});

Deno.test("report_transfer: unexpected RPC error throws (generic 500 in index), no telegram", async () => {
  const f = fake();
  f.deps.db.insertOpenReport = async () => { throw new Error("db"); };
  let threw = false;
  try { await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps); } catch { threw = true; }
  assert(threw);
  assertEquals(f.sent.length, 0);
});

Deno.test("telegram only when the RPC reports inserted=true", async () => {
  const f = fake();
  f.deps.db.insertOpenReport = async () => false;
  await handleOrderLink({ action: "report_transfer", token: T1 }, f.deps);
  assertEquals(f.sent.length, 0);
});

Deno.test("view drops image paths outside the order's workspace and never signs them", async () => {
  const signed: string[] = [];
  const f = fake({ items: [
    { ...items[0], image_path: "w1/own.jpg" },
    { ...items[0], position: 1, image_path: "w2/foreign.jpg" },
    { ...items[0], position: 2, image_path: "../w2/x.jpg" },
  ] });
  const orig = f.deps.db.signImageUrls;
  f.deps.db.signImageUrls = async (p) => { signed.push(...p); return await orig(p); };
  const r = await handleOrderLink({ action: "view", token: T1 }, f.deps);
  const out = (r.body as { items: { imageUrl: string | null }[] }).items;
  assertEquals(out.map((i) => i.imageUrl), ["https://signed.example/w1/own.jpg?t=1", null, null]);
  assertEquals(signed, ["w1/own.jpg"]);
});

Deno.test("isOwnImagePath: strict workspace-confined storage paths", () => {
  assert(isOwnImagePath("w1/a.jpg", "w1"));
  assert(isOwnImagePath("w1/sub/dir_1/a-b.v2.jpg", "w1"));
  assert(!isOwnImagePath("w1/../w2/x.jpg", "w1"));
  assert(!isOwnImagePath("w1/./x", "w1"));
  assert(!isOwnImagePath("w1//x", "w1"));
  assert(!isOwnImagePath("w1/", "w1"));
  assert(!isOwnImagePath("w1", "w1"));
  assert(!isOwnImagePath("w1/a\\b.jpg", "w1"));
  assert(!isOwnImagePath("w2/x.jpg", "w1"));
  assert(!isOwnImagePath("../w1/x.jpg", "w1"));
  assert(!isOwnImagePath("w1/.hidden", "w1"));
  assert(!isOwnImagePath("w1/x.jpg\n", "w1"));
  assert(!isOwnImagePath(null, "w1"));
  assert(!isOwnImagePath("w1/a.jpg", "w.1"));
});
