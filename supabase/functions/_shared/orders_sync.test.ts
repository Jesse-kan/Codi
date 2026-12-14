import { assert, assertEquals } from "jsr:@std/assert@1";
import { collectPages, handleOrdersSync, PAGE_CAP } from "./orders_sync.ts";
import type { SyncDeps } from "./orders_sync.ts";
import type { OrderRow } from "./orders_sheet.ts";

const KEY = "k".repeat(24);
const WS = "11111111-1111-4111-8111-111111111111";
const EPOCH = "1970-01-01T00:00:00.000Z";

type O = Record<string, unknown>;
function mkOrder(i: number, ts: string): O {
  return { id: `id-${String(i).padStart(5, "0")}`, workspace_id: WS, order_code: `CD-${i}`, status: "pending",
    tracking_step: 0, sale_price: 1000, deposit_pct: 50, created_at: ts, updated_at: ts, updated_by: i % 2 ? "u1" : "u2" };
}
function fake(all: O[], opts: { emailFail?: boolean } = {}) {
  const calls = { orders: 0, emails: [] as string[][], childChunks: [] as number[] };
  const deps: SyncDeps = {
    async fetchOrders({ workspaceId, since, limit }): Promise<OrderRow[]> {
      calls.orders++;
      return all
        .filter((o) => o.workspace_id === workspaceId && (since === null || (o.updated_at as string) > since))
        .sort((a, b) => ((a.updated_at as string) + (a.id as string)).localeCompare((b.updated_at as string) + (b.id as string)))
        .slice(0, Math.min(limit, 1000)) as unknown as OrderRow[];
    },
    async fetchChildren(ids) {
      calls.childChunks.push(ids.length);
      return { items: [], tracking: [], payments: [] };
    },
    async fetchEmails(ids) {
      calls.emails.push(ids);
      if (opts.emailFail) throw new Error("boom");
      return { u1: "a@x.vn", u2: "b@x.vn" };
    },
  };
  return { deps, calls };
}
const req = (body: unknown, headers: Record<string, string> = { "x-sync-key": KEY }, method = "POST") =>
  new Request("http://x/orders-sync", { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined });
const run = (r: Request, deps: SyncDeps, key: string | undefined = KEY) => handleOrdersSync(r, deps, key);

Deno.test("auth: 405, 500 when key unset, 401 wrong/missing key", async () => {
  const { deps, calls } = fake([]);
  assertEquals((await run(req({}, undefined, "GET"), deps)).status, 405);
  assertEquals((await handleOrdersSync(req({ workspace_id: WS, since: null }), deps, undefined)).status, 500);
  assertEquals((await run(req({ workspace_id: WS, since: null }), deps, "")).status, 500);
  assertEquals((await run(req({ workspace_id: WS, since: null }, {}), deps)).status, 401);
  assertEquals((await run(req({ workspace_id: WS, since: null }, { "x-sync-key": "nope" }), deps)).status, 401);
  assertEquals(calls.orders, 0);
});

Deno.test("validation: 400 on bad workspace_id, bad since, bad json", async () => {
  const { deps } = fake([]);
  assertEquals((await run(req({ workspace_id: "abc", since: null }), deps)).status, 400);
  assertEquals((await run(req({ since: null }), deps)).status, 400);
  assertEquals((await run(req({ workspace_id: WS, since: "not a date" }), deps)).status, 400);
  assertEquals((await run(req({ workspace_id: WS, since: 5 }), deps)).status, 400);
  const bad = new Request("http://x", { method: "POST", headers: { "x-sync-key": KEY }, body: "{" });
  assertEquals((await run(bad, deps)).status, 400);
  assertEquals((await run(req({ workspace_id: WS }), deps)).status, 200); // since omitted = null
});

Deno.test("first call returns rows + cursor; second call with cursor returns []", async () => {
  const all = [mkOrder(1, "2026-12-14T01:00:00.100000+00:00"), mkOrder(2, "2026-12-14T02:00:00.200000+00:00"),
    { ...mkOrder(3, "2026-12-14T03:00:00+00:00"), workspace_id: "other" }];
  const { deps } = fake(all);
  const b1 = await (await run(req({ workspace_id: WS, since: null }), deps)).json();
  assertEquals(b1.rows.length, 2);
  assertEquals(b1.rows[0]["Mã đơn"], "CD-1");
  assertEquals(b1.rows[0]["Người cập nhật cuối"], "a@x.vn");
  assertEquals(b1.cursor, "2026-12-14T02:00:00.200000+00:00");
  assertEquals(b1.hasMore, false);
  const b2 = await (await run(req({ workspace_id: WS, since: b1.cursor }), deps)).json();
  assertEquals(b2.rows, []);
  assertEquals(b2.cursor, b1.cursor);
  assertEquals(b2.hasMore, false);
});

Deno.test("empty result with null since gives epoch cursor", async () => {
  const { deps } = fake([]);
  const b = await (await run(req({ workspace_id: WS, since: null }), deps)).json();
  assertEquals(b.cursor, EPOCH);
  assertEquals(b.rows, []);
});

Deno.test("cap: never splits a group of equal timestamps across the boundary", async () => {
  const all: O[] = [];
  for (let i = 0; i < PAGE_CAP - 3; i++) all.push(mkOrder(i, new Date(Date.UTC(2026, 11, 14) + i * 1000).toISOString()));
  // distinct timestamps for the first block; verify they are distinct below
  const base = all.length;
  const SAME = "2027-01-01T00:00:00+00:00";
  for (let i = 0; i < 6; i++) all.push(mkOrder(base + i, SAME)); // group straddles the cap
  assertEquals(new Set(all.slice(0, base).map((o) => o.updated_at)).size, base);
  const { deps } = fake(all);
  const b1 = await (await run(req({ workspace_id: WS, since: null }), deps)).json();
  assertEquals(b1.rows.length, base); // trailing equal-timestamp group dropped
  assertEquals(b1.hasMore, true);
  assert(b1.cursor < SAME);
  const b2 = await (await run(req({ workspace_id: WS, since: b1.cursor }), deps)).json();
  assertEquals(b2.rows.length, 6);
  assertEquals(b2.hasMore, false);
  assertEquals(b2.cursor, SAME);
  const b3 = await (await run(req({ workspace_id: WS, since: b2.cursor }), deps)).json();
  assertEquals(b3.rows, []);
});

Deno.test("cap: exactly cap rows is not hasMore; whole page one group returns the page", async () => {
  const exact: O[] = [];
  for (let i = 0; i < PAGE_CAP; i++) exact.push(mkOrder(i, `2026-12-14T00:00:00.${String(i).padStart(6, "0")}+00:00`));
  const r1 = await (await run(req({ workspace_id: WS, since: null }), fake(exact).deps)).json();
  assertEquals(r1.rows.length, PAGE_CAP);
  assertEquals(r1.hasMore, false);

  const same: O[] = [];
  for (let i = 0; i < PAGE_CAP + 5; i++) same.push(mkOrder(i, "2026-12-14T00:00:00+00:00"));
  const r2 = await (await run(req({ workspace_id: WS, since: null }), fake(same).deps)).json();
  assertEquals(r2.rows.length, PAGE_CAP);
  assertEquals(r2.hasMore, true);
});

Deno.test("children fetched in chunks of 50; emails batched by distinct updater; failure -> ''", async () => {
  const all: O[] = [];
  for (let i = 0; i < 450; i++) all.push(mkOrder(i, `2026-12-14T00:00:00.${String(i).padStart(6, "0")}+00:00`));
  const f = fake(all);
  const b = await (await run(req({ workspace_id: WS, since: null }), f.deps)).json();
  assertEquals(f.calls.childChunks, [50, 50, 50, 50, 50, 50, 50, 50, 50]);
  assertEquals(f.calls.emails.length, 1);
  assertEquals([...f.calls.emails[0]].sort(), ["u1", "u2"]);
  assertEquals(b.rows.length, 450);

  const g = fake([mkOrder(1, "2026-12-14T00:00:00+00:00")], { emailFail: true });
  const res = await run(req({ workspace_id: WS, since: null }), g.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).rows[0]["Người cập nhật cuối"], "");
});

Deno.test("response never contains customer_token", async () => {
  const o = { ...mkOrder(1, "2026-12-14T00:00:00+00:00"), customer_token: "SECRETTOKEN" };
  const text = await (await run(req({ workspace_id: WS, since: null }), fake([o]).deps)).text();
  assertEquals(text.includes("SECRETTOKEN"), false);
});

Deno.test("1200 changed orders are delivered completely across calls (no loss, no duplicates)", async () => {
  const all: O[] = [];
  for (let i = 0; i < 1200; i++) all.push(mkOrder(i, new Date(Date.UTC(2026, 11, 14) + i * 1000).toISOString()));
  const { deps } = fake(all);
  const seen: string[] = [];
  let since: string | null = null;
  for (let n = 0; n < 10; n++) {
    const b: { rows: Record<string, string>[]; cursor: string; hasMore: boolean } =
      await (await run(req({ workspace_id: WS, since }), deps)).json();
    seen.push(...b.rows.map((r) => r["Mã đơn"]));
    since = b.cursor;
    if (!b.hasMore) break;
  }
  assertEquals(seen.length, 1200);
  assertEquals(new Set(seen).size, 1200);
});

Deno.test("clamp guard: a full max_rows response fails with 500 instead of advancing the cursor", async () => {
  const all: O[] = [];
  for (let i = 0; i < 1000; i++) all.push(mkOrder(i, new Date(Date.UTC(2026, 11, 14) + i * 1000).toISOString()));
  const { deps } = fake(all);
  deps.fetchOrders = async () => all as unknown as OrderRow[]; // server ignored our limit
  assertEquals((await run(req({ workspace_id: WS, since: null }), deps)).status, 500);
});

Deno.test("collectPages reads every page of a clamped, range-paged query", async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => i);
  const calls: number[] = [];
  const got = await collectPages(async (from, to) => { calls.push(from); return rows.slice(from, Math.min(to + 1, from + 1000)); });
  assertEquals(got, rows);
  assertEquals(calls, [0, 1000, 2000]);
  assertEquals((await collectPages(async () => [])).length, 0);
  const exact = await collectPages(async (from) => (from === 0 ? rows.slice(0, 1000) : []));
  assertEquals(exact.length, 1000);
});
