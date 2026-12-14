import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { handleTelegramTest } from "../_shared/telegram_connect.ts";
import { corsHeaders, json, telegramSend } from "../_shared/http.ts";

const env = (n: string) => Deno.env.get(n) || "";
const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

// Deployed WITH JWT verification (default): only logged-in users reach this code.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ message: "Yêu cầu không hợp lệ" }, 405);
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer .+/i.test(auth)) return json({ message: "Không có quyền" }, 401);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ message: "Yêu cầu không hợp lệ" }, 400); }
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false },
    global: { headers: { Authorization: auth } },
  });
  try {
    const r = await handleTelegramTest({ workspace_id: body?.workspace_id }, {
      async isOwner(ws) {
        const { data, error } = await asUser.rpc("my_workspaces");
        if (error) return false;
        return (data as { workspace_id: string }[] ?? []).some((w) => w.workspace_id === ws);
      },
      async getSettings(ws) {
        const { data, error } = await service.from("shop_settings").select("shop_name,telegram_chat_id").eq("workspace_id", ws).maybeSingle();
        if (error) throw new Error("db");
        return data;
      },
      telegram: { send: telegramSend },
    });
    return json(r.body, r.status);
  } catch {
    return json({ message: "Có lỗi xảy ra, vui lòng thử lại." }, 500);
  }
});
