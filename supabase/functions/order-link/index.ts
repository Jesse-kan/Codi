import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { handleOrderLink } from "../_shared/order_view.ts";
import type { Deps } from "../_shared/order_view.ts";
import { corsHeaders, json, telegramSend } from "../_shared/http.ts";

const db = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", {
  auth: { persistSession: false },
});
const BUCKET = "studio-images";

// Only what the customer view needs: no profit, notes, customer_phone, exchange_rate, bank_owner.
const ORDER_COLS = "id,workspace_id,order_code,customer_name,policy,sale_price,deposit_pct,vn_ship,status,tracking_step,version";
const SETTINGS_COLS = "workspace_id,shop_name,bank_id,bank_number,deposit_policy,default_deposit_pct,telegram_chat_id";

const CODES = ["INVALID_PCT", "DEPOSIT_EXISTS", "DEPOSIT_REPORT_OPEN", "ORDER_NOT_OPEN", "PAYMENT_EXISTS", "NOT_FOUND"];
// Map a Postgres error message to one of our known codes; anything else becomes a generic failure.
const codeOf = (m: string) => CODES.find((c) => m.includes(c)) ?? "db";

function fail(): never { throw new Error("db"); }

const deps: Deps = {
  db: {
    async findOrderByToken(token) {
      const o = await db.from("orders").select(ORDER_COLS).eq("customer_token", token).maybeSingle();
      if (o.error) fail();
      if (!o.data) return null;
      const s = await db.from("shop_settings").select(SETTINGS_COLS).eq("workspace_id", o.data.workspace_id).maybeSingle();
      if (s.error) fail();
      return { order: o.data, settings: s.data };
    },
    async loadChildren(orderId) {
      const [items, tracking, payments, reports] = await Promise.all([
        db.from("order_items").select("name,variant,qty,subtotal_vnd,image_path,position").eq("order_id", orderId).order("position"),
        db.from("order_tracking").select("leg,code,carrier").eq("order_id", orderId).order("leg").order("code").order("id"),
        db.from("order_payments").select("kind,amount").eq("order_id", orderId),
        db.from("payment_reports").select("kind").eq("order_id", orderId).eq("status", "open"),
      ]);
      if (items.error || tracking.error || payments.error || reports.error) fail();
      return { items: items.data, tracking: tracking.data, payments: payments.data, openReports: reports.data };
    },
    async insertOpenReport({ orderId, kind, amount }) {
      const r = await db.rpc("customer_report_transfer", { p_order: orderId, p_kind: kind, p_amount: amount });
      if (r.error) throw new Error(codeOf(r.error.message));
      return r.data?.inserted === true;
    },
    async setDepositPct(orderId, pct) {
      const r = await db.rpc("customer_choose_deposit", { p_order: orderId, p_pct: pct });
      if (r.error) throw new Error(codeOf(r.error.message));
      const o = await db.from("orders").select(ORDER_COLS).eq("id", orderId).single();
      if (o.error) fail();
      return o.data;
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
