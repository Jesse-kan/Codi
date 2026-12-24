import { draftUrls, saveLinks, targets } from "../_shared/studio_social.mjs";
import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { writeRefusal } from "../_shared/studio_roles.mjs";
import {
  analyzeSystem, cleanAnalysis, cleanPosts, cleanProducts, generateInstructions,
  imageUrl, parseModelJson,
} from "../_shared/studio_ai.mjs";
import { cleanLines, resolveLines, visibleLineNames } from "../_shared/studio_lines.mjs";
import {
  DEFAULT_PROVIDER, aiReadiness, checkImageHeaders, imagePlan, isOwnStorageUrl, missingKeyFailure, modelFor,
  networkFailure, normalizeProvider, parseProviderResponse, providerFailure, providerLabel, providerRequest,
  readBodyLimited, resolveProvider, toBase64,
} from "../_shared/studio_provider.mjs";
import { POST_CHANGES, postChange, sheetStatus } from "../_shared/studio_post_change.mjs";
import { LATE_MS, connectionProblem, contentProblem, current, outcome, publish } from "../_shared/studio_publish.mjs";
import { readStats } from "../_shared/studio_stats.mjs";
import { open } from "../_shared/studio_connect.mjs";
import { SheetError, sendToSheet } from "../_shared/studio_sheets.mjs";
import { WORKSPACE_ID_PATTERN, ingestScope, memberDecision, syncNote } from "../_shared/studio_scope.mjs";

const env = (name: string) => Deno.env.get(name) || "";
// The one shop that has the Google Sheets / Telegram bridge and may receive javis_ingest. It is a shop id, not a secret.
const bridgeWorkspace = () => env("STUDIO_WORKSPACE_ID").trim();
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
  destinations: { channel: string; name: string; url: string }[];
  lease_until: string | null; auto_accounts: Record<string, string>;
};
type Publication = {
  post_id: string; channel: string; account_id: string; revision: number; state: string;
  container_id: string | null; permalink: string | null; error: string | null;
};

async function socialDirectory(workspace: string) {
  const shop = data(await db.from("studio_workspaces").select("state").eq("id", workspace).single());
  need(shop, "Không tìm thấy shop.", 404);
  return shop.state?.settings?.socialLinks;
}

function socialInput<T>(read: () => T): T {
  try { return read(); }
  catch (e) { throw new InputError(e instanceof Error ? e.message : "Liên kết không hợp lệ."); }
}

async function signedImage(path: string | null, seconds: number) {
  if (!path) return "";
  const signed = data(await db.storage.from(bucket).createSignedUrl(path, seconds));
  if (!signed?.signedUrl) throw new Error("Không tạo được link ảnh.");
  return signed.signedUrl;
}

async function sheet(post: Post) {
  await sendToSheet({
    post_id: post.workspace_id + "_" + post.id, tuyen_do: post.line, caption: post.caption,
    anh_url: await signedImage(post.image_path, 7 * 86400), kenh: post.channels.join(", "),
    gio_dang: localTime(post.scheduled_at), trang_thai: sheetStatus(post.status),
  }, { url: env("STUDIO_SHEETS_URL"), token: env("STUDIO_SHEETS_TOKEN") });
}

async function telegramCall(method: string, message: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${env("STUDIO_TELEGRAM_TOKEN")}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env("STUDIO_TELEGRAM_CHAT"), ...message }),
    signal: AbortSignal.timeout(15000),
  });
  return { response, body: await response.json() };
}

async function telegram(post: Post) {
  const pages = (post.destinations || []).map(x => x.channel + " · " + x.name + " " + x.url);
  // With auto-posting the message says what is already up, so nobody posts the same thing twice.
  const auto = Object.keys(post.auto_accounts || {}).length
    ? ["Cần cậu xem lại:\n" + outcome(post, await publicationsOf(post)).lines.join("\n")] : [post.channels.join(", ")];
  const base = [`Đến giờ đăng · ${post.line}`, ...auto, ...pages, post.caption].join("\n\n");
  const image = await signedImage(post.image_path, 3600);
  const photo = Boolean(image && base.length <= 1024);
  const suffix = image ? "\n\nẢnh: " + image : "";
  const limit = 4096 - suffix.length;
  const shortened = base.length > limit ? base.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : base;
  const { response, body } = await telegramCall(photo ? "sendPhoto" : "sendMessage",
    photo ? { photo: image, caption: base } : { text: shortened + suffix });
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

async function publicationsOf(post: Post) {
  return data(await db.from("studio_publications").select("post_id,channel,account_id,revision,state,container_id,permalink,error")
    .eq("workspace_id", post.workspace_id).eq("post_id", post.id)) as Publication[];
}

async function publishChannel(post: Post, channel: string, account: string, rows: Publication[]) {
  const row = rows.find((r) => r.channel === channel) || null;
  if (row && ["published", "unknown", "failed"].includes(row.state)) return;
  const store = async (patch: Record<string, unknown>) => {
    data(await db.from("studio_publications").upsert({
      workspace_id: post.workspace_id, post_id: post.id, channel, account_id: account, revision: post.revision,
      container_id: row?.container_id ?? null, permalink: null, error: null, ...patch, updated_at: new Date().toISOString(),
    }, { onConflict: "workspace_id,post_id,channel" }));
  };
  const save = async (patch: Record<string, unknown>) => {
    // Last look before anything becomes public: this run must still own the post.
    const mine = data(await db.from("studio_posts").select("id").eq("workspace_id", post.workspace_id).eq("id", post.id)
      .eq("status", "Scheduled").eq("revision", post.revision).eq("lease_until", post.lease_until).maybeSingle());
    if (!mine || Date.parse(post.lease_until as string) < Date.now() + 30000) throw new Error("Lease lost.");
    await store(patch);
  };
  const fail = (error: string) => store({ state: "failed", error });
  if (row?.state !== "publishing" && Date.now() - Date.parse(post.scheduled_at) > LATE_MS) {
    return await fail("Đã quá giờ hẹn hơn 1 tiếng nên không tự đăng nữa.");
  }
  const connection = data(await db.from("studio_connections").select("token_box,status,expires_at,scopes")
    .eq("workspace_id", post.workspace_id).eq("channel", channel).eq("account_id", account).maybeSingle());
  const problem = connectionProblem(channel, connection) || contentProblem(channel, post.caption, post.image_path);
  if (row?.state !== "publishing" && problem) return await fail(problem);
  let token = "";
  try {
    token = await open(env("STUDIO_CONNECT_KEY"), [post.workspace_id, channel, account].join(":"), connection?.token_box);
  } catch {
    if (row?.state !== "publishing") return await fail("Không mở được kết nối đã lưu. Kết nối lại.");
  }
  const result = await publish({ channel, account, token, caption: post.caption, row, save,
    image: post.image_path ? await signedImage(post.image_path, 3600) : "" });
  if (result) await store(result);
}

// Posts one claimed post to its approved accounts, then writes down where it stands.
async function publishPost(post: Post) {
  const rows = current(post, await publicationsOf(post)) as Publication[];
  // A channel that throws keeps its saved state; the next run continues from there.
  await Promise.allSettled(Object.entries(post.auto_accounts).map(([channel, account]) => publishChannel(post, channel, account, rows)));
  const result = outcome(post, await publicationsOf(post));
  const bridged = post.workspace_id === bridgeWorkspace() && env("STUDIO_TELEGRAM_TOKEN") && env("STUDIO_TELEGRAM_CHAT");
  let patch: Record<string, unknown> = {};
  if (result.complete) patch = { status: "Published", sheet_dirty: true, last_error: null };
  // The bridge shop hears the rest from the Telegram reminder. Other shops have no reminder, so the post list says it.
  else if (!result.pending && !bridged) patch = { status: "DeliveryUnknown", sheet_dirty: true, last_error: result.lines.join(". ").slice(0, 900) };
  const saved = data(await db.from("studio_posts").update({ ...patch, lease_until: null }).eq("workspace_id", post.workspace_id)
    .eq("id", post.id).eq("lease_until", post.lease_until).select("id").maybeSingle());
  if (saved && result.complete && bridged) {
    await telegramCall("sendMessage", { text: [`Đã tự đăng · ${post.line}`, ...result.lines].join("\n") }).catch(() => {});
  }
}

async function drain(only?: string[]) {
  need(env("STUDIO_SHEETS_URL") && env("STUDIO_SHEETS_TOKEN"), "Chưa cấu hình cầu nối Google Sheets.", 503);
  // Telegram first: a failed Sheets write pushes retry_after forward, which would hide a due post from the reminder.
  const jobs = only || (env("STUDIO_TELEGRAM_TOKEN") && env("STUDIO_TELEGRAM_CHAT") ? ["telegram", "sheet"] : ["sheet"]);
  const outcome = { sheet: 0, telegram: 0, failed: 0 };
  for (const job of jobs) {
    const batch = data(await db.rpc("studio_claim", { shop: bridgeWorkspace(), job })) as Post[];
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
            : error instanceof SheetError || (error instanceof InputError && job === "telegram") ? error.message
            : "Đồng bộ Sheets thất bại.",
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

// Writes to Sheets right after a change, without making the user wait. The post is already saved and marked sheet_dirty,
// so anything missed here (Google down, another write in progress) is picked up by the next studio-tick.
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };
function syncSoon(workspace: string) {
  if (syncNote(workspace, bridgeWorkspace()).synced) EdgeRuntime.waitUntil(drain(["sheet"]).catch(() => {}));
}

const autoColumns = "channel,account_id,name,status,expires_at,scopes";
// The accounts of this shop that CODI may post to, and why not when it may not. No token leaves the server.
async function autoAccounts(workspace: string) {
  const items = data(await db.from("studio_connections").select(autoColumns).eq("workspace_id", workspace).order("name")) || [];
  return items.map((item) => ({ channel: item.channel, account_id: item.account_id, name: item.name, problem: connectionProblem(item.channel, item) }));
}

// Auto-posting is public and cannot be undone, so only the owner may turn it on or change a post that has it on.
async function autoInput(value: unknown, role: string, workspace: string, post: { channels: string[]; caption: string; image: string | null }) {
  if (value === undefined || value === null) return {};
  need(typeof value === "object" && !Array.isArray(value), "Lựa chọn tự đăng không hợp lệ.");
  const chosen = Object.entries(value as Record<string, unknown>);
  if (!chosen.length) return {};
  need(role === "owner", "Chỉ chủ shop được bật tự đăng.", 403);
  const accounts = await autoAccounts(workspace);
  for (const [channel, id] of chosen) {
    need(post.channels.includes(channel), "Kênh tự đăng phải nằm trong các kênh của bài.");
    const account = accounts.find((item) => item.channel === channel && item.account_id === id);
    const problem = account ? account.problem : "Tài khoản tự đăng không còn kết nối. Tải lại rồi chọn lại.";
    need(!problem, String(problem));
    const content = contentProblem(channel, post.caption, post.image);
    need(!content, String(content));
  }
  return Object.fromEntries(chosen) as Record<string, string>;
}

async function writer(req: Request, workspace: string) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  need(bearer, "Cần đăng nhập Studio.", 401);
  const { data: identity, error } = await db.auth.getUser(bearer);
  need(!error && identity.user, "Phiên đăng nhập hết hạn.", 401);
  const membership = data(await db.from("studio_members").select("role")
    .eq("workspace_id", workspace).eq("user_id", identity.user.id).maybeSingle());
  // Any shop the user belongs to is allowed; no row for THIS shop means 403 (decided in _shared/studio_scope.mjs).
  const decision = memberDecision(membership);
  need(decision.ok, String(decision.message), decision.status);
  return decision.role as string;
}

// One model call, for either provider. The request, reply parsing and error text come from _shared/studio_provider.mjs.
// Turns every failure (missing key, network, timeout, HTTP error, blocked or empty reply) into a Vietnamese InputError.
// There is NO fallback to the other provider: a failure is reported and the user picks again.
async function callModel(provider: string, system: string, content: unknown, maxTokens: number, timeoutMs: number, json = false) {
  const secret = env(provider === "claude" ? "STUDIO_ANTHROPIC_KEY" : "STUDIO_GEMINI_KEY");
  if (!secret) {
    const missing = missingKeyFailure(provider);
    throw new InputError(missing.message, missing.status);
  }
  let call;
  try {
    call = providerRequest(provider, { model: modelFor(provider, env), system, content, maxTokens, json });
  } catch {
    throw new InputError(`Tên mô hình ${providerLabel(provider)} không hợp lệ. Báo chủ shop kiểm tra STUDIO_${provider === "claude" ? "CLAUDE" : "GEMINI"}_MODEL.`, 503);
  }
  let response: Response;
  try {
    response = await fetch(call.url, {
      method: "POST",
      headers: { ...call.headers, [call.keyHeader]: secret },
      body: JSON.stringify(call.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const slow = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
    const failure = networkFailure(provider, slow, timeoutMs);
    throw new InputError(failure.message, failure.status);
  }
  if (!response.ok) {
    const failure = providerFailure(provider, response.status, await response.text().catch(() => ""));
    throw new InputError(failure.message, failure.status);
  }
  const parsed = parseProviderResponse(provider, await response.json().catch(() => null));
  if (!parsed.ok) throw new InputError(parsed.message, parsed.status);
  return { output: parsed.output as string, truncated: parsed.truncated as boolean };
}

async function ai(body: Record<string, unknown>, provider: string) {
  const name = providerLabel(provider);
  if (body.action === "rewrite_caption") {
    const { output } = await callModel(provider,
      "Viết lại caption tiếng Việt theo giọng đã cho, giữ giá và CTA. Chỉ trả caption.",
      JSON.stringify({ caption: text(body.caption, 4000), tone: text(body.tone, 150) }), 4096, 55000);
    return { status: "ok", provider, caption: output };
  }
  const products = cleanProducts(body.products);
  need(products.length, "Kho đồ chưa có món hợp lệ để soạn bài.");
  const max = Number.isInteger(body.max_posts) && (body.max_posts as number) >= 1 && (body.max_posts as number) <= 5
    ? body.max_posts as number : 5;
  const input = { dna: body.dna, products, cta: body.cta };
  const { output, truncated } = await callModel(provider, generateInstructions(products.length, max),
    JSON.stringify(input), 4096, 100000, true);
  const posts = cleanPosts(parseModelJson(output, "array"), max);
  need(posts.length, truncated
    ? `${name} viết quá dài nên bị cắt giữa chừng. Thử lại với ít món hơn.`
    : `${name} trả dữ liệu sai định dạng, không có bài nào dùng được. Thử lại.`, 502);
  return { status: "ok", provider, posts };
}

// Gemini only: this server downloads one of ITS OWN storage images (a signed link it just made for a path that
// passed imagePath()), at most 5 MB and only jpeg/png/webp, then sends it inline as base64. It never fetches
// an address typed by a user.
async function ownImage(link: string) {
  need(isOwnStorageUrl(link, env("SUPABASE_URL")), "Ảnh phải thuộc kho của Studio.");
  let response: Response;
  try {
    response = await fetch(link, { redirect: "error", signal: AbortSignal.timeout(20000) });
  } catch {
    throw new InputError("Không tải được ảnh từ kho Studio để gửi cho Gemini. Thử lại.", 502);
  }
  need(response.ok, "Không tải được ảnh từ kho Studio để gửi cho Gemini. Thử lại.", 502);
  const check = checkImageHeaders(response.headers.get("content-type"), response.headers.get("content-length"));
  if (!check.ok) throw new InputError(check.message as string, check.status as number);
  const bytes = await readBodyLimited(response);
  need(bytes, "Ảnh vượt quá 5 MB nên Gemini không đọc được. Hãy chọn ảnh nhỏ hơn.", 413);
  return { mime: check.mime as string, data: toBase64(bytes as Uint8Array) };
}

async function analyzeImage(body: Record<string, unknown>, workspace: string, provider: string) {
  const name = providerLabel(provider);
  const plan = imagePlan(provider, { hasPath: Boolean(body.image_path), hasUrl: Boolean(body.image_url) });
  if (plan.refusal) throw new InputError(plan.refusal.message, plan.refusal.status);
  let image: unknown;
  if (body.image_path) {
    const link = await signedImage(imagePath(body.image_path, workspace), 300);
    if (plan.mode === "inline") {
      const file = await ownImage(link);
      image = { type: "image_data", mime: file.mime, data: file.data };
    } else {
      image = { type: "image_url", url: link };
    }
  } else {
    need(body.image_url, "Cần ảnh hoặc link ảnh để AI xem.");
    const url = imageUrl(body.image_url);
    need(url, "Link ảnh phải bắt đầu bằng https://, không chứa tài khoản và dài tối đa 2000 ký tự.");
    // Claude downloads the URL itself: this server never fetches a client-supplied address.
    image = { type: "image_url", url };
  }
  // The lines this shop offers (hidden ones left out) come from the database, never from the browser.
  const { data: shop } = await db.from("studio_workspaces").select("state").eq("id", workspace).maybeSingle();
  const offered = visibleLineNames(resolveLines(shop?.state));
  const { output } = await callModel(provider, analyzeSystem(offered), [
    image,
    { type: "text", text: "Phân tích ảnh sản phẩm này theo đúng định dạng JSON đã yêu cầu." },
  ], 1024, 55000, true);
  const analysis = cleanAnalysis(parseModelJson(output, "object"), [...offered, "Chưa phân loại"]);
  need(analysis, `${name} không nhận ra món trong ảnh hoặc trả sai định dạng. Thử lại với ảnh rõ hơn.`, 502);
  return { status: "ok", provider, analysis };
}

// The shop's default provider. If the migration has not been run yet the column is missing: use the default, do not fail.
async function shopProvider(workspace: string) {
  const { data: row, error } = await db.from("studio_workspaces").select("ai_provider").eq("id", workspace).maybeSingle();
  return !error && normalizeProvider(row?.ai_provider) || DEFAULT_PROVIDER;
}

// Live likes and comments of posts CODI published itself. Read only; a channel that cannot be read is null.
async function postStats(workspace: string, ids: string[]) {
  const [rows, accounts] = await Promise.all([
    db.from("studio_publications").select("post_id,channel,account_id,remote_id").eq("workspace_id", workspace)
      .in("post_id", ids).in("channel", ["FB", "IG"]).eq("state", "published").not("remote_id", "is", null),
    db.from("studio_connections").select("channel,account_id,token_box").eq("workspace_id", workspace).eq("status", "ok"),
  ]);
  const tokens = new Map<string, string>();
  for (const c of data(accounts) || []) {
    const key = [workspace, c.channel, c.account_id].join(":");
    try { tokens.set(key, await open(env("STUDIO_CONNECT_KEY"), key, c.token_box)); } catch { /* reconnect needed: shown as no data */ }
  }
  const stats: Record<string, Record<string, unknown>> = {};
  await Promise.all((data(rows) || []).map(async (r) => {
    const token = tokens.get([workspace, r.channel, r.account_id].join(":"));
    const read = token ? await readStats({ channel: r.channel, id: r.remote_id, token }) : null;
    (stats[r.post_id] ||= {})[r.channel] = read;
  }));
  return stats;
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
      // Claimed first so the Sheets write below cannot take a due post, and run on its own so Sheets trouble cannot stop it.
      const due = ((await db.rpc("studio_publish_claim")).data || []) as Post[];
      if (due.length) EdgeRuntime.waitUntil(Promise.allSettled(due.map(publishPost)));
      return reply({ status: "ok", publishing: due.length, ...await drain() });
    }
    const workspace = body.workspace_id;
    need(typeof workspace === "string" && WORKSPACE_ID_PATTERN.test(workspace), "Workspace không hợp lệ.");

    if (body.action === "javis_ingest") {
      // The Javis key is shared, so it stays limited to the one configured shop (plan P3).
      const scope = ingestScope(workspace, bridgeWorkspace());
      need(scope.ok, String(scope.message), scope.status);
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
      const [w, posts, inbox, results, accounts] = await Promise.all([
        db.from("studio_workspaces").select("state,revision").eq("id", workspace).single(),
        db.from("studio_posts").select("id,line,caption,channels,destinations,product_ids,image_path,scheduled_at,status,revision,sheet_dirty,last_error,auto_accounts")
          .eq("workspace_id", workspace).order("scheduled_at").limit(500),
        db.from("studio_inbox").select("draft").eq("workspace_id", workspace).is("imported_at", null).order("created_at").limit(20),
        db.from("studio_publications").select("post_id,channel,revision,state,permalink,error").eq("workspace_id", workspace)
          .order("updated_at", { ascending: false }).limit(1000),
        role === "owner" ? autoAccounts(workspace) : [],
      ]);
      const published = data(results) || [];
      // ai_ready only says whether each secret is set. Never put a key value in this response.
      return reply({ ...data(w), role, social_ready: true, ai_provider: await shopProvider(workspace), ai_ready: aiReadiness(env),
        sync_enabled: syncNote(workspace, bridgeWorkspace()).synced,
        auto_accounts: accounts,
        posts: (data(posts) || []).map((post) => ({ ...post, publications: current(post, published.filter((r) => r.post_id === post.id)) })),
        inbox: (data(inbox) || []).map(row => row.draft) });
    }
    const refusal = writeRefusal(role, String(body.action));
    need(!refusal, refusal as string, 403);
    if (body.action === "post_stats") {
      need(role === "owner", "Chỉ chủ shop xem được số liệu bài đăng.", 403);
      need(Array.isArray(body.post_ids) && body.post_ids.length <= 30, "Danh sách bài không hợp lệ.");
      return reply({ status: "ok", stats: await postStats(workspace, body.post_ids.map(postId)) });
    }

    if (body.action === "save") {
      const snapshot = body.state;
      need(snapshot && typeof snapshot === "object" && Array.isArray(snapshot.products) &&
        Array.isArray(snapshot.drafts) && snapshot.settings && Number.isInteger(body.revision), "Dữ liệu Studio không hợp lệ.");
      for (const entry of [...snapshot.products, ...snapshot.drafts]) postId(entry?.id);
      need(typeof snapshot.settings === "object" && !Array.isArray(snapshot.settings), "Cài đặt không hợp lệ.");
      const previous = await socialDirectory(workspace);
      snapshot.settings.socialLinks = socialInput(() => saveLinks(role, previous, snapshot.settings.socialLinks));
      if (snapshot.settings.lines !== undefined) {
        const checked = cleanLines(snapshot.settings.lines);
        need(checked.ok, String(checked.message));
        snapshot.settings.lines = checked.lines;
      }
      for (const draft of snapshot.drafts) {
        socialInput(() => draftUrls(draft.targetUrls));
        need(typeof draft.caption === "string" && Array.isArray(draft.channels) &&
          draft.channels.every((channel: string) => channels.includes(channel)) &&
          Array.isArray(draft.productIds), "Bản nháp không đúng cấu trúc.");
      }
      const revision = data(await db.rpc("studio_save_workspace", { shop: workspace, expected: body.revision, snapshot }));
      need(revision !== null, "Dữ liệu đã thay đổi trên thiết bị khác. Tải lại trước khi đồng bộ.", 409);
      return reply({ status: "ok", revision });
    }
    if (body.action === "generate_plan" || body.action === "rewrite_caption" || body.action === "analyze_image") {
      const choice = resolveProvider(role, body.provider, await shopProvider(workspace));
      if (choice.refusal) throw new InputError(choice.refusal.message, choice.refusal.status);
      return reply(body.action === "analyze_image"
        ? await analyzeImage(body, workspace, choice.provider as string)
        : await ai(body, choice.provider as string));
    }
    const id = postId(body.post_id);
    if (body.action === "approve_post") {
      need(Array.isArray(body.channels) && body.channels.length && body.channels.every((c: string) => channels.includes(c)), "Chọn kênh đăng hợp lệ.");
      const directory = await socialDirectory(workspace);
      const destinations = socialInput(() => targets(directory, body.channels, body.target_urls));
      const caption = text(body.caption, 4000), image = imagePath(body.image_path, workspace);
      data(await db.from("studio_posts").upsert({
        destinations, auto_accounts: await autoInput(body.auto_accounts, role, workspace, { channels: body.channels, caption, image }),
        workspace_id: workspace, id, line: text(body.tuyen_do, 120), caption,
        channels: [...new Set(body.channels)], image_path: image, scheduled_at: future(body.scheduled_time),
        product_ids: Array.isArray(body.product_ids) ? body.product_ids.slice(0, 20).map(postId) : [],
      }, { onConflict: "workspace_id,id", ignoreDuplicates: true }));
      // Only the configured shop has the Sheets/Telegram bridge. For any other shop say so instead of promising a sync.
      const note = syncNote(workspace, bridgeWorkspace());
      syncSoon(workspace);
      return reply({ status: "ok", message: note.message, synced: note.synced });
    }

    need(POST_CHANGES.includes(body.action), "Tác vụ không hợp lệ.");
    need(Number.isInteger(body.revision), "Hãy tải lại lịch trước khi sửa.");
    const edit = body.action === "edit_post";
    const caption = edit ? text(body.caption, 4000) : undefined;
    const { patch, refuse } = postChange(body.action, {
      caption,
      scheduledAt: body.action === "reschedule_post" || (edit && body.scheduled_time !== undefined) ? future(body.scheduled_time) : undefined,
    });
    const auto: Record<string, unknown> = {};
    if (edit || body.action === "reschedule_post") {
      const before = data(await db.from("studio_posts").select("channels,caption,image_path,auto_accounts")
        .eq("workspace_id", workspace).eq("id", id).maybeSingle());
      need(before, "Không tìm thấy bài.", 404);
      need(role === "owner" || !Object.keys(before.auto_accounts).length, "Bài này đang bật tự đăng nên chỉ chủ shop được sửa.", 403);
      if (edit && body.image_path) auto.image_path = imagePath(body.image_path, workspace);
      auto.auto_accounts = await autoInput(edit && body.auto_accounts !== undefined ? body.auto_accounts : before.auto_accounts, role, workspace, {
        channels: before.channels, caption: caption ?? before.caption, image: (auto.image_path ?? before.image_path) as string | null,
      });
    }
    const updated = data(await db.from("studio_posts").update({
      ...patch, ...auto, sheet_dirty: true, revision: body.revision + 1, retry_after: new Date().toISOString(), last_error: null,
    }).eq("workspace_id", workspace).eq("id", id).eq("revision", body.revision).is("lease_until", null)
      .is("sending_since", null).not("status", "in", `(${refuse.join(",")})`).select("id").maybeSingle());
    need(updated, "Bài đang đồng bộ, đã đăng, đã hủy hoặc vừa đổi trên thiết bị khác. Tải lại rồi thử lại.", 409);
    syncSoon(workspace);
    return reply({ status: "ok" });
  } catch (error) {
    return error instanceof InputError
      ? reply({ status: "error", message: error.message }, error.status)
      : reply({ status: "error", message: "Studio chưa xử lý được yêu cầu." }, 500);
  }
});
