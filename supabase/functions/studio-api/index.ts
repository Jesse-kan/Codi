import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { writeRefusal } from "../_shared/studio_roles.mjs";
import {
  ANALYZE_SYSTEM, claudeFailure, cleanAnalysis, cleanPosts, cleanProducts, generateInstructions,
  imageUrl, parseModelJson,
} from "../_shared/studio_ai.mjs";

const env = (name: string) => Deno.env.get(name) || "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const origin = env("STUDIO_WEB_ORIGIN") || "https://jesse-kan.github.io";
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const channels = ["IG", "Threads", "FB"];
const bucket = "studio-images";

class InputError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: cors });
}

function need(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) throw new InputError(message, status);
}

function data<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw new Error("Lỗi truy cập dữ liệu Studio.");
  return result.data;
}

function text(value: unknown, max: number) {
  need(typeof value === "string" && value.trim() && value.length <= max, "Trường văn bản không hợp lệ.");
  return value.trim();
}

function postId(value: unknown) {
  need(typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value), "Mã bài không hợp lệ.");
  return value;
}

function future(value: unknown) {
  need(typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value), "Cần ngày giờ đầy đủ theo giờ Việt Nam.");
  const wall = value.replace(" ", "T") + ":00";
  const check = new Date(wall + "Z");
  const date = new Date(wall + "+07:00");
  need(Number.isFinite(check.getTime()) && check.toISOString().slice(0, 19) === wall &&
    Number.isFinite(date.getTime()) && date.getTime() > Date.now(), "Ngày giờ đăng phải hợp lệ và ở tương lai.");
  return date.toISOString();
}

function localTime(iso: string) {
  return new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 16).replace("T", " ");
}

function imagePath(value: unknown, workspace: string) {
  if (!value) return null;
  need(typeof value === "string" && value.startsWith(workspace + "/") &&
    /^[a-f0-9-]+\/[a-f0-9-]+\.(jpg|png|webp)$/.test(value), "Ảnh phải thuộc kho của Studio.");
  return value;
}

type Post = {
  workspace_id: string; id: string; line: string; caption: string; channels: string[];
  image_path: string | null; scheduled_at: string; status: string; revision: number;
  lease_until: string | null;
};

async function signedImage(path: string | null, seconds: number) {
  if (!path) return "";
  const signed = data(await db.storage.from(bucket).createSignedUrl(path, seconds));
  if (!signed?.signedUrl) throw new Error("Không tạo được link ảnh.");
  return signed.signedUrl;
}

async function sheet(post: Post) {
  const response = await fetch(env("STUDIO_SHEETS_URL"), {
    method: "POST",
    headers: { authorization: "Bearer " + env("STUDIO_SHEETS_TOKEN"), "content-type": "application/json" },
    body: JSON.stringify({
      post_id: post.workspace_id + "_" + post.id, tuyen_do: post.line, caption: post.caption,
      anh_url: await signedImage(post.image_path, 7 * 86400), kenh: post.channels.join(", "),
      gio_dang: localTime(post.scheduled_at), trang_thai: post.status,
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok || (await response.json()).status !== "ok") throw new Error("Google Sheets chưa xác nhận đồng bộ.");
}

async function telegram(post: Post) {
  const base = [`Đến giờ đăng · ${post.line}`, post.channels.join(", "), post.caption].join("\n\n");
  const image = await signedImage(post.image_path, 3600);
  const photo = Boolean(image && base.length <= 1024);
  const suffix = image ? "\n\nẢnh: " + image : "";
  const limit = 4096 - suffix.length;
  const shortened = base.length > limit ? base.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : base;
  const response = await fetch(`https://api.telegram.org/bot${env("STUDIO_TELEGRAM_TOKEN")}/${photo ? "sendPhoto" : "sendMessage"}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env("STUDIO_TELEGRAM_CHAT"),
      ...(photo ? { photo: image, caption: base } : { text: shortened + suffix }) }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json();
  if (!response.ok || body.ok !== true) {
    const code = Number.isInteger(body.error_code) ? body.error_code : response.status;
    const description = typeof body.description === "string" ? body.description : "";
    let reason = `Telegram từ chối tin (${code}).`;
    if (code === 401 || code === 404) reason = "Telegram không chấp nhận token bot.";
    else if (/chat not found/i.test(description)) reason = "Telegram không tìm thấy cuộc trò chuyện.";
    else if (code === 403) reason = "Telegram không cho bot gửi vào cuộc trò chuyện này.";
    throw new InputError(reason, 502);
  }
}

async function drain() {
  need(env("STUDIO_SHEETS_URL") && env("STUDIO_SHEETS_TOKEN"), "Chưa cấu hình cầu nối Google Sheets.", 503);
  const jobs = env("STUDIO_TELEGRAM_TOKEN") && env("STUDIO_TELEGRAM_CHAT") ? ["sheet", "telegram"] : ["sheet"];
  const outcome = { sheet: 0, telegram: 0, failed: 0 };
  for (const job of jobs) {
    const batch = data(await db.rpc("studio_claim", { shop: env("STUDIO_WORKSPACE_ID"), job })) as Post[];
    await Promise.all(batch.map(async (post) => {
      let patch: Record<string, unknown>;
      try {
        if (job === "sheet") await sheet(post);
        else await telegram(post);
        patch = job === "sheet"
          ? { sheet_dirty: false, last_error: null }
          : { status: "Sent", sheet_dirty: true, sending_since: null, last_error: null };
        outcome[job as "sheet" | "telegram"]++;
      } catch (error) {
        outcome.failed++;
        const ambiguous = job === "telegram" && !(error instanceof InputError);
        patch = {
          last_error: ambiguous ? "Chưa xác định Telegram đã nhận tin."
            : error instanceof InputError && job === "telegram" ? error.message : "Đồng bộ Sheets thất bại.",
          retry_after: new Date(Date.now() + 120000).toISOString(),
          ...(ambiguous ? { status: "DeliveryUnknown", sheet_dirty: true } : {}),
          ...(job === "telegram" ? { sending_since: null } : {}),
        };
      }
      data(await db.from("studio_posts").update({ ...patch, lease_until: null })
        .eq("workspace_id", post.workspace_id).eq("id", post.id).eq("lease_until", post.lease_until));
    }));
  }
  return outcome;
}

async function writer(req: Request, workspace: string) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  need(bearer, "Cần đăng nhập Studio.", 401);
  const { data: identity, error } = await db.auth.getUser(bearer);
  need(!error && identity.user, "Phiên đăng nhập hết hạn.", 401);
  const membership = data(await db.from("studio_members").select("role")
    .eq("workspace_id", workspace).eq("user_id", identity.user.id).maybeSingle());
  need(membership, "Tài khoản chưa được cấp quyền Studio.", 403);
  return membership.role;
}

// One Anthropic call. Turns every failure (network, timeout, HTTP error) into a Vietnamese InputError.
async function claude(system: string, content: unknown, maxTokens: number, timeoutMs: number) {
  need(env("STUDIO_ANTHROPIC_KEY"), "Chưa cấu hình Claude cho Studio.", 503);
  let response: Response;
  try {
    response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env("STUDIO_ANTHROPIC_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env("STUDIO_CLAUDE_MODEL") || "claude-sonnet-5-5", max_tokens: maxTokens,
        system, messages: [{ role: "user", content }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const slow = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new InputError(slow
      ? `Claude trả lời quá lâu (hơn ${Math.round(timeoutMs / 1000)} giây). Thử lại, hoặc chọn ít món hơn.`
      : "Không kết nối được tới Claude. Thử lại sau ít phút.", slow ? 504 : 502);
  }
  if (!response.ok) {
    const failure = claudeFailure(response.status, await response.text().catch(() => ""));
    throw new InputError(failure.message, failure.status);
  }
  const result = await response.json().catch(() => null);
  const output = result?.content?.filter((part: { type?: string }) => part.type === "text")
    .map((part: { text: string }) => part.text).join("").trim();
  need(output, "Claude không trả nội dung.", 502);
  return { output: output as string, truncated: result?.stop_reason === "max_tokens" };
}

async function ai(body: Record<string, unknown>) {
  if (body.action === "rewrite_caption") {
    const { output } = await claude(
      "Viết lại caption tiếng Việt theo giọng đã cho, giữ giá và CTA. Chỉ trả caption.",
      JSON.stringify({ caption: text(body.caption, 4000), tone: text(body.tone, 150) }), 4096, 55000);
    return { status: "ok", caption: output };
  }
  const products = cleanProducts(body.products);
  need(products.length, "Kho đồ chưa có món hợp lệ để soạn bài.");
  const max = Number.isInteger(body.max_posts) && (body.max_posts as number) >= 1 && (body.max_posts as number) <= 5
    ? body.max_posts as number : 5;
  const input = { dna: body.dna, products, cta: body.cta };
  const { output, truncated } = await claude(generateInstructions(products.length, max), JSON.stringify(input), 4096, 100000);
  const posts = cleanPosts(parseModelJson(output, "array"), max);
  need(posts.length, truncated
    ? "Claude viết quá dài nên bị cắt giữa chừng. Thử lại với ít món hơn."
    : "Claude trả dữ liệu sai định dạng, không có bài nào dùng được. Thử lại.", 502);
  return { status: "ok", posts };
}

async function analyzeImage(body: Record<string, unknown>, workspace: string) {
  let url: string | null;
  if (body.image_path) {
    url = await signedImage(imagePath(body.image_path, workspace), 300);
  } else {
    need(body.image_url, "Cần ảnh hoặc link ảnh để AI xem.");
    url = imageUrl(body.image_url);
    need(url, "Link ảnh phải bắt đầu bằng https://, không chứa tài khoản và dài tối đa 2000 ký tự.");
  }
  // Claude downloads the URL itself: this server never fetches a client-supplied address.
  const { output } = await claude(ANALYZE_SYSTEM, [
    { type: "image", source: { type: "url", url } },
    { type: "text", text: "Phân tích ảnh sản phẩm này theo đúng định dạng JSON đã yêu cầu." },
  ], 1024, 55000);
  const analysis = cleanAnalysis(parseModelJson(output, "object"));
  need(analysis, "Claude không nhận ra món trong ảnh hoặc trả sai định dạng. Thử lại với ảnh rõ hơn.", 502);
  return { status: "ok", analysis };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    need(req.method === "POST", "Cần gửi POST.", 405);
    const raw = await req.text();
    need(raw.length <= 2 * 1024 * 1024, "Dữ liệu vượt quá giới hạn.", 413);
    let body;
    try { body = JSON.parse(raw); } catch { throw new InputError("JSON không hợp lệ."); }
    need(body && typeof body === "object" && !Array.isArray(body), "Yêu cầu không hợp lệ.");
    const auth = req.headers.get("authorization");
    if (body.action === "tick") {
      need(env("STUDIO_WORKER_TOKEN") && auth === "Bearer " + env("STUDIO_WORKER_TOKEN"), "Chưa xác thực.", 401);
      return reply({ status: "ok", ...await drain() });
    }
    const workspace = body.workspace_id;
    need(typeof workspace === "string" && /^[a-f0-9-]{36}$/.test(workspace), "Workspace không hợp lệ.");

    need(workspace === env("STUDIO_WORKSPACE_ID"), "Workspace ngoài phạm vi.", 403);
    if (body.action === "javis_ingest") {
      need(env("STUDIO_JAVIS_TOKEN") && auth === "Bearer " + env("STUDIO_JAVIS_TOKEN"), "Chưa xác thực.", 401);
      need(body.schema === "codi-javis-drafts-v1" && Array.isArray(body.drafts) &&
        body.drafts.length > 0 && body.drafts.length <= 20, "Thiếu bản nháp Javis hợp lệ.");
      const inbox = body.drafts.map((d: Record<string, unknown>) => {
        const id = postId(d.id);
        need(id.length <= 80 && typeof d.source_url === "string", "Bản nháp thiếu nguồn hoặc mã hợp lệ.");
        let url;
        try { url = new URL(d.source_url); } catch { throw new InputError("URL nguồn không hợp lệ."); }
        need(url.protocol === "https:" && !url.username && !url.password, "Nguồn phải dùng HTTPS.");
        need(Array.isArray(d.channels) && d.channels.length && d.channels.every((c) => channels.includes(c)), "Kênh không hợp lệ.");
        return { workspace_id: workspace, id, draft: {
          id, tuyen_do: text(d.tuyen_do, 120), caption: text(d.caption, 4000), channels: [...new Set(d.channels)],
          product_ids: Array.isArray(d.product_ids) ? d.product_ids.slice(0, 20).map(postId) : [],
          scheduled_time: "", source_url: url.href,
        } };
      });
      data(await db.from("studio_inbox").upsert(inbox, { onConflict: "workspace_id,id", ignoreDuplicates: true }));
      return reply({ status: "ok" });
    }

    const role = await writer(req, workspace);
    if (body.action === "read") {
      const [w, posts, inbox] = await Promise.all([
        db.from("studio_workspaces").select("state,revision").eq("id", workspace).single(),
        db.from("studio_posts").select("id,line,caption,channels,product_ids,image_path,scheduled_at,status,revision,sheet_dirty,last_error")
          .eq("workspace_id", workspace).order("scheduled_at").limit(500),
        db.from("studio_inbox").select("draft").eq("workspace_id", workspace).is("imported_at", null).order("created_at").limit(20),
      ]);
      return reply({ ...data(w), role, posts: data(posts) || [], inbox: (data(inbox) || []).map(row => row.draft) });
    }
    const refusal = writeRefusal(role, String(body.action));
    need(!refusal, refusal as string, 403);

    if (body.action === "save") {
      const snapshot = body.state;
      need(snapshot && typeof snapshot === "object" && Array.isArray(snapshot.products) &&
        Array.isArray(snapshot.drafts) && snapshot.settings && Number.isInteger(body.revision), "Dữ liệu Studio không hợp lệ.");
      for (const entry of [...snapshot.products, ...snapshot.drafts]) postId(entry?.id);
      for (const draft of snapshot.drafts) {
        need(typeof draft.caption === "string" && Array.isArray(draft.channels) &&
          draft.channels.every((channel: string) => channels.includes(channel)) &&
          Array.isArray(draft.productIds), "Bản nháp không đúng cấu trúc.");
      }
      const revision = data(await db.rpc("studio_save_workspace", { shop: workspace, expected: body.revision, snapshot }));
      need(revision !== null, "Dữ liệu đã thay đổi trên thiết bị khác. Tải lại trước khi đồng bộ.", 409);
      return reply({ status: "ok", revision });
    }
    if (body.action === "generate_plan" || body.action === "rewrite_caption") return reply(await ai(body));
    if (body.action === "analyze_image") return reply(await analyzeImage(body, workspace));
    const id = postId(body.post_id);
    if (body.action === "approve_post") {
      need(Array.isArray(body.channels) && body.channels.length && body.channels.every((c: string) => channels.includes(c)), "Chọn kênh đăng hợp lệ.");
      data(await db.from("studio_posts").upsert({
        workspace_id: workspace, id, line: text(body.tuyen_do, 120), caption: text(body.caption, 4000),
        channels: [...new Set(body.channels)], image_path: imagePath(body.image_path, workspace), scheduled_at: future(body.scheduled_time),
        product_ids: Array.isArray(body.product_ids) ? body.product_ids.slice(0, 20).map(postId) : [],
      }, { onConflict: "workspace_id,id", ignoreDuplicates: true }));
      return reply({ status: "ok", message: "Đã lưu lịch. Đang chờ đồng bộ Google Sheets." });
    }

    need(body.action === "reschedule_post" || body.action === "mark_published", "Tác vụ không hợp lệ.");
    need(Number.isInteger(body.revision), "Hãy tải lại lịch trước khi sửa.");
    const reschedule = body.action === "reschedule_post";
    const patch = reschedule ? { scheduled_at: future(body.scheduled_time), status: "Scheduled" } : { status: "Published" };
    const updated = data(await db.from("studio_posts").update({
      ...patch, sheet_dirty: true, revision: body.revision + 1, retry_after: new Date().toISOString(), last_error: null,
    }).eq("workspace_id", workspace).eq("id", id).eq("revision", body.revision).is("lease_until", null)
      .is("sending_since", null).neq("status", "Published").select("id").maybeSingle());
    need(updated, "Bài đang đồng bộ, đã đăng hoặc vừa đổi trên thiết bị khác. Tải lại rồi thử lại.", 409);
    return reply({ status: "ok" });
  } catch (error) {
    return error instanceof InputError
      ? reply({ status: "error", message: error.message }, error.status)
      : reply({ status: "error", message: "Studio chưa xử lý được yêu cầu." }, 500);
  }
});
