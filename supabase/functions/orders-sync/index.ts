// n8n pulls changed orders for the Google Sheets mirror. Deployed with --no-verify-jwt; guarded by header x-sync-key.
// CALLER CONTRACT: updated_at is assigned mid-transaction but rows become visible at commit, so a slower
// transaction can commit with an updated_at older than a cursor already issued. n8n MUST call with
// since = cursor minus 120 seconds (upserts are idempotent on "Mã đơn"). `gt` semantics stay strict so a repeat
// call with the returned cursor returns []. PostgREST max_rows = 1000: every query here stays below it or is range-paged.
import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { collectPages, handleOrdersSync } from "../_shared/orders_sync.ts";
import type { SyncDeps } from "../_shared/orders_sync.ts";

const db = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", {
  auth: { persistSession: false },
});

// Explicit column lists; customer_token is deliberately never selected.
const ORDER_COLS = "id,order_code,customer_name,customer_phone,notes,currency,exchange_rate,sale_price,profit,deposit_pct,vn_ship,status,tracking_step,created_at,updated_at,updated_by";
const ITEM_COLS = "order_id,position,name,variant,qty";
const TRACK_COLS = "order_id,leg,code";
const PAY_COLS = "order_id,kind,amount";

const deps: SyncDeps = {
  async fetchOrders({ workspaceId, since, limit }) {
    let q = db.from("orders").select(ORDER_COLS).eq("workspace_id", workspaceId);
    if (since !== null) q = q.gt("updated_at", since);
    const r = await q.order("updated_at", { ascending: true }).order("id", { ascending: true }).limit(limit);
    if (r.error) throw new Error("db");
    return r.data;
  },
  async fetchChildren(ids) {
    // Paged by range on a unique key so a chunk with >1000 child rows is never silently truncated.
    const all = async (table: string, cols: string) =>
      await collectPages(async (from, to) => {
        const r = await db.from(table).select(cols).in("order_id", ids).order("id", { ascending: true }).range(from, to);
        if (r.error) throw new Error("db");
        return r.data as unknown as Record<string, unknown>[];
      });
    const [items, tracking, payments] = await Promise.all([
      all("order_items", ITEM_COLS), all("order_tracking", TRACK_COLS), all("order_payments", PAY_COLS),
    ]);
    // deno-lint-ignore no-explicit-any
    return { items, tracking, payments } as any;
  },
  async fetchEmails(ids) {
    const out: Record<string, string> = {};
    await Promise.all(ids.map(async (id) => {
      const r = await db.auth.admin.getUserById(id);
      if (!r.error && r.data.user?.email) out[id] = r.data.user.email;
    }));
    return out;
  },
};

Deno.serve((req) => handleOrdersSync(req, deps, Deno.env.get("ORDERS_SYNC_KEY")));
