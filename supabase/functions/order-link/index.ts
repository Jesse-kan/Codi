import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { handleOrderLink } from "../_shared/order_view.ts";
import type { Deps } from "../_shared/order_view.ts";
import { corsHeaders, json, telegramSend } from "../_shared/http.ts";

const db = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", {
  auth: { persistSession: false },
});
const BUCKET = "studio-images";

function fail(): never { throw new Error("db"); }

const deps: Deps = {
  db: {
    async findOrderByToken(token) {
      const o = await db.from("orders").select("*").eq("customer_token", token).maybeSingle();
      if (o.error) fail();
      if (!o.data) return null;
      const s = await db.from("shop_settings").select("*").eq("workspace_id", o.data.workspace_id).maybeSingle();
      if (s.error) fail();
      return { order: o.data, settings: s.data };
    },
    async loadChildren(orderId) {
      const [items, tracking, payments, reports] = await Promise.all([
        db.from("order_items").select("name,variant,qty,subtotal_vnd,image_path,position").eq("order_id", orderId).order("position"),
        db.from("order_tracking").select("leg,code,carrier").eq("order_id", orderId),
        db.from("order_payments").select("kind,amount").eq("order_id", orderId),
        db.from("payment_reports").select("kind").eq("order_id", orderId).eq("status", "open"),
      ]);
      if (items.error || tracking.error || payments.error || reports.error) fail();
      return { items: items.data, tracking: tracking.data, payments: payments.data, openReports: reports.data };
    },
    async insertOpenReport({ orderId, kind, amount }) {
      // The partial unique index (one open report per order+kind) is the "on conflict do nothing":
      // PostgREST cannot target a partial index, so a duplicate surfaces as 23505 and means "not inserted".
      const r = await db.from("payment_reports").insert({ order_id: orderId, kind, amount, status: "open" }).select("id");
      if (r.error) { if (r.error.code === "23505") return false; fail(); }
      return (r.data?.length ?? 0) > 0;
    },
    async setDepositPct(orderId, pct) {
      const cur = await db.from("orders").select("workspace_id,version").eq("id", orderId).single();
      if (cur.error) fail();
      const up = await db.from("orders")
        .update({ deposit_pct: pct, version: cur.data.version + 1, updated_at: new Date().toISOString() })
        .eq("id", orderId).eq("version", cur.data.version).select("*").single();
      if (up.error) fail();
      const act = await db.from("order_activity").insert({
        workspace_id: cur.data.workspace_id, order_id: orderId, actor: null, actor_label: "Khách",
        action: "deposit_pct_chosen", detail: { pct },
      });
      if (act.error) fail();
      return up.data;
    },
    async signImageUrls(paths) {
      const r = await db.storage.from(BUCKET).createSignedUrls(paths, 3600);
      const out: Record<string, string> = {};
      for (const e of r.data ?? []) if (e.path && e.signedUrl) out[e.path] = e.signedUrl;
      return out;
    },
  },
  telegram: { send: async (chatId, text) => {
    const r = await telegramSend(chatId, text);
    return { ok: r.ok, status: r.status };
  } },
  log: (event, data) => console.log(JSON.stringify({ event, ...data })),
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  const generic = (status: number) => json({ message: "Yêu cầu không hợp lệ" }, status);
  if (req.method !== "POST") return generic(405);
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return generic(400);
    body = parsed;
  } catch {
    return generic(400);
  }
  try {
    const r = await handleOrderLink({ action: body.action, token: body.token, pct: body.pct }, deps);
    return json(r.body, r.status);
  } catch {
    return json({ message: "Có lỗi xảy ra, vui lòng thử lại." }, 500);
  }
});
