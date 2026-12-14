// orders-sync request logic (pure of Deno/Supabase; all I/O via SyncDeps).
import { safeEqual } from "./auth.ts";
import { mapOrderRow } from "./orders_sheet.ts";
import type { ItemRow, OrderRow, PaymentRow, TrackingRow } from "./orders_sheet.ts";

export const PAGE_CAP = 2000;
export const CHILD_CHUNK = 200;
const EPOCH = "1970-01-01T00:00:00.000Z";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Child<T> = T & { order_id: string };
export interface SyncDeps {
  // orders of one shop with updated_at > since (null = all), ordered updated_at asc, id asc, at most `limit` rows.
  fetchOrders(a: { workspaceId: string; since: string | null; limit: number }): Promise<OrderRow[]>;
  fetchChildren(orderIds: string[]): Promise<{
    items: Child<ItemRow>[]; tracking: Child<TrackingRow>[]; payments: Child<PaymentRow>[];
  }>;
  fetchEmails(userIds: string[]): Promise<Record<string, string>>;
}

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } });

export async function handleOrdersSync(req: Request, deps: SyncDeps, expectedKey: string | undefined): Promise<Response> {
  if (req.method !== "POST") return reply({ message: "Method not allowed" }, 405);
  if (!expectedKey) {
    console.error("sync_key_missing");
    return reply({ message: "Server chưa cấu hình" }, 500);
  }
  if (!safeEqual(req.headers.get("x-sync-key") || "", expectedKey)) return reply({ message: "Unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    const p = await req.json();
    if (!p || typeof p !== "object" || Array.isArray(p)) return reply({ message: "Bad request" }, 400);
    body = p;
  } catch {
    return reply({ message: "Bad request" }, 400);
  }
  const ws = body.workspace_id;
  if (typeof ws !== "string" || !UUID.test(ws)) return reply({ message: "Bad request" }, 400);
  const sinceIn = body.since ?? null;
  if (sinceIn !== null && (typeof sinceIn !== "string" || Number.isNaN(Date.parse(sinceIn)))) {
    return reply({ message: "Bad request" }, 400);
  }

  try {
    const fetched = await deps.fetchOrders({ workspaceId: ws, since: sinceIn, limit: PAGE_CAP + 1 });
    let page = fetched.slice(0, PAGE_CAP);
    let hasMore = fetched.length > PAGE_CAP;
    if (hasMore) {
      // Never split a group of equal updated_at across the cap: drop the trailing group that continues past it.
      const boundary = fetched[PAGE_CAP].updated_at;
      const trimmed = page.filter((o) => o.updated_at !== boundary);
      if (trimmed.length > 0) page = trimmed; // else the whole page is one group: return it as is
    }

    const ids = page.map((o) => o.id);
    const items: Child<ItemRow>[] = [], tracking: Child<TrackingRow>[] = [], payments: Child<PaymentRow>[] = [];
    for (let i = 0; i < ids.length; i += CHILD_CHUNK) {
      const c = await deps.fetchChildren(ids.slice(i, i + CHILD_CHUNK));
      items.push(...c.items); tracking.push(...c.tracking); payments.push(...c.payments);
    }
    const updaters = [...new Set(page.map((o) => o.updated_by).filter((u): u is string => !!u))];
    let emails: Record<string, string> = {};
    if (updaters.length) {
      try { emails = await deps.fetchEmails(updaters); } catch { console.error("email_lookup_failed"); }
    }
    const by = <T extends { order_id: string }>(xs: T[]) => {
      const m = new Map<string, T[]>();
      for (const x of xs) m.set(x.order_id, [...(m.get(x.order_id) ?? []), x]);
      return m;
    };
    const bi = by(items), bt = by(tracking), bp = by(payments);
    const rows = page.map((o) =>
      mapOrderRow(o, bi.get(o.id) ?? [], bt.get(o.id) ?? [], bp.get(o.id) ?? [], o.updated_by ? emails[o.updated_by] ?? "" : "")
    );
    const cursor = page.length ? page[page.length - 1].updated_at as string : sinceIn ?? EPOCH;
    return reply({ rows, cursor, hasMore });
  } catch {
    console.error("orders_sync_failed");
    return reply({ message: "Có lỗi xảy ra" }, 500);
  }
}
