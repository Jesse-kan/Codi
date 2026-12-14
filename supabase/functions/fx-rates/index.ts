// Daily FX refresh. Deployed with --no-verify-jwt; called by pg_cron via pg_net with header x-fx-key.
import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { json } from "../_shared/http.ts";
import { parseRates } from "./parse.ts";

const SOURCE = "https://open.er-api.com/v6/latest/USD";
const MIN_RATES = 100; // guard against a truncated upstream response
const FAIL_MSG = "Không lấy được tỷ giá";

const db = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", {
  auth: { persistSession: false },
});

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ message: "Method not allowed" }, 405);
  const expected = Deno.env.get("FX_RATES_KEY") || "";
  if (!expected) {
    console.error("fx_key_missing");
    return json({ message: "Server chưa cấu hình" }, 500);
  }
  if (!safeEqual(req.headers.get("x-fx-key") || "", expected)) return json({ message: "Unauthorized" }, 401);

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  let rates;
  try {
    const res = await fetch(SOURCE, { signal: ctl.signal });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    rates = parseRates(await res.json());
    if (rates.length < MIN_RATES) throw new Error(`only ${rates.length} rates`);
  } catch (e) {
    console.error("fx_fetch_failed", e instanceof Error ? e.message : "unknown");
    return json({ message: FAIL_MSG }, 502);
  } finally {
    clearTimeout(timer);
  }

  const fetched_at = new Date().toISOString();
  const { error } = await db.from("fx_rates").upsert(
    rates.map((r) => ({ code: r.code, vnd_per_unit: r.vndPerUnit, fetched_at })),
    { onConflict: "code" },
  );
  if (error) {
    console.error("fx_upsert_failed", error.code ?? "");
    return json({ message: FAIL_MSG }, 502);
  }
  return json({ ok: true, count: rates.length });
});
