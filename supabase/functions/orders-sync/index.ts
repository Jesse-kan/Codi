// n8n pulls changed orders for the Google Sheets mirror. Deployed with --no-verify-jwt; guarded by header x-sync-key.
import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { handleOrdersSync } from "../_shared/orders_sync.ts";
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
    const [i, t, p] = await Promise.all([
      db.from("order_items").select(ITEM_COLS).in("order_id", ids),
      db.from("order_tracking").select(TRACK_COLS).in("order_id", ids),
      db.from("order_payments").select(PAY_COLS).in("order_id", ids),
    ]);
    if (i.error || t.error || p.error) throw new Error("db");
    return { items: i.data, tracking: t.data, payments: p.data };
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
