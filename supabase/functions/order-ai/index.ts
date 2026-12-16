// order-ai: drafts an order from pasted chat text or screenshots (phase 3).
// It only READS: it never writes an order, never stores the image, and never logs customer content.
// The owner reviews the draft in the form and presses save.
import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import {
  checkOrderAiInput, cleanOrderDraft, dailyLimit, ORDER_SYSTEM, orderAiContent, tierOf,
} from "../_shared/order_ai.mjs";
import { parseModelJson } from "../_shared/studio_ai.mjs";
import {
  modelFor, networkFailure, parseProviderResponse, providerFailure, providerRequest,
} from "../_shared/studio_provider.mjs";

const env = (name: string) => Deno.env.get(name) || "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": env("STUDIO_WEB_ORIGIN") || "https://jesse-kan.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
  "Cache-Control": "no-store",
};
const MAX_BODY = 7 * 1024 * 1024;
const TIMEOUT_MS = 55000;

class InputError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

// Own key first (so a paid key can be used for orders without touching Studio), then the Studio key.
const geminiKey = () => env("ORDER_AI_GEMINI_KEY") || env("STUDIO_GEMINI_KEY");

async function owner(req: Request, workspace: string) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!bearer) throw new InputError("Cần đăng nhập.", 401);
  const { data: identity, error } = await db.auth.getUser(bearer);
  if (error || !identity.user) throw new InputError("Phiên đăng nhập hết hạn.", 401);
  const { data: m, error: e2 } = await db.from("studio_members").select("role")
    .eq("workspace_id", workspace).eq("user_id", identity.user.id).maybeSingle();
  if (e2) throw new Error("db");
  // Same rule as reading orders: only a shop owner.
  if (!m || m.role !== "owner") throw new InputError("Chỉ chủ shop mới dùng được nhập nhanh bằng AI.", 403);
}

async function askGemini(content: unknown) {
  const key = geminiKey();
  if (!key) throw new InputError("Chưa cấu hình khóa Gemini cho nhập nhanh. Chủ shop cần đặt ORDER_AI_GEMINI_KEY (hoặc STUDIO_GEMINI_KEY).", 503);
  let call;
  try {
    call = providerRequest("gemini", { model: modelFor("gemini", env), system: ORDER_SYSTEM, content, maxTokens: 1500, json: true });
  } catch {
    throw new InputError("Tên mô hình Gemini không hợp lệ. Chủ shop kiểm tra STUDIO_GEMINI_MODEL.", 503);
  }
  let response: Response;
  try {
    response = await fetch(call.url, {
      method: "POST",
      headers: { ...call.headers, [call.keyHeader]: key },
      body: JSON.stringify(call.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const slow = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
    const f = networkFailure("gemini", slow, TIMEOUT_MS);
    throw new InputError(f.message, f.status);
  }
  if (!response.ok) {
    const f = providerFailure("gemini", response.status, await response.text().catch(() => ""));
    throw new InputError(f.message, f.status);
  }
  const parsed = parseProviderResponse("gemini", await response.json().catch(() => null));
  if (!parsed.ok) throw new InputError(parsed.message, parsed.status);
  return parsed.output;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  try {
    if (req.method !== "POST") throw new InputError("Cần gửi POST.", 405);
    const raw = await req.text();
    if (raw.length > MAX_BODY) throw new InputError("Dữ liệu vượt quá giới hạn.", 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { throw new InputError("JSON không hợp lệ."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Yêu cầu không hợp lệ.");
    const workspace = body.workspace_id;
    if (typeof workspace !== "string" || !/^[a-f0-9-]{36}$/.test(workspace)) throw new InputError("Cửa hàng không hợp lệ.");

    await owner(req, workspace);
    const input = checkOrderAiInput(body);
    if (!input.ok) throw new InputError(input.message, input.status);

    // Cost guard: take one use of today's quota before calling the model, give it back if the model fails.
    const limit = dailyLimit(env("ORDER_AI_DAILY_LIMIT"));
    const taken = await db.rpc("order_ai_take", { p_workspace: workspace, p_limit: limit });
    if (taken.error) throw new Error("db");
    if (taken.data === -1) throw new InputError(`Hôm nay đã dùng hết ${limit} lượt nhập nhanh bằng AI. Mai dùng tiếp, hoặc nhập tay.`, 429);

    let output: string;
    try {
      output = await askGemini(orderAiContent(input));
    } catch (error) {
      await db.rpc("order_ai_refund", { p_workspace: workspace });
      throw error;
    }
    const cleaned = cleanOrderDraft(parseModelJson(output, "object"));
    if (!cleaned) {
      await db.rpc("order_ai_refund", { p_workspace: workspace });
      throw new InputError("AI không đọc được thông tin đơn trong nội dung này. Thử ảnh rõ hơn hoặc nhập tay.", 502);
    }
    return reply({ status: "ok", tier: tierOf(env("ORDER_AI_TIER")), remaining: taken.data, draft: cleaned.draft, missing: cleaned.missing });
  } catch (error) {
    if (error instanceof InputError) return reply({ status: "error", message: error.message }, error.status);
    console.log(JSON.stringify({ event: "order_ai_failed" })); // no customer content, no key
    return reply({ status: "error", message: "Chưa xử lý được yêu cầu. Thử lại sau." }, 500);
  }
});
