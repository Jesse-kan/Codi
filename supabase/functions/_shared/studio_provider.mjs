// AI provider layer for studio-api (pure, no Deno, no network): which provider may run, the request each
// provider expects, how to read its reply and how to turn its errors into Vietnamese text.
// Kept as .mjs so `npm test` (Node) imports the very same code the Edge Function runs.
// Nothing here reads a secret value: callers pass keys to fetch themselves, and `aiReadiness` only returns booleans.
import { claudeFailure } from "./studio_ai.mjs";

export const PROVIDERS = ["gemini", "claude"];
export const DEFAULT_PROVIDER = "gemini";
export const PROVIDER_LABELS = { gemini: "Gemini", claude: "Claude" };

// Gemini default: a stable Flash-Lite model that the pricing page lists with a free tier and that takes image input
// (https://ai.google.dev/gemini-api/docs/models, /pricing). Always overridable with STUDIO_GEMINI_MODEL.
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
export const GEMINI_KEY_NAME = "STUDIO_GEMINI_KEY";
export const CLAUDE_KEY_NAME = "STUDIO_ANTHROPIC_KEY";
// Gemini counts hidden "thinking" tokens inside maxOutputTokens, so leave room or a reply can be cut before it starts.
export const GEMINI_THINKING_HEADROOM = 4096;

export function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || PROVIDER_LABELS[DEFAULT_PROVIDER];
}

// Returns 'gemini' | 'claude', or null when `value` is anything else (case and spaces matter on purpose).
export function normalizeProvider(value) {
  return typeof value === "string" && PROVIDERS.includes(value) ? value : null;
}

// ---------------------------------------------------------------- who may pick the provider
// Always returns { provider, refusal } (one of them null).
// Owner: any provider per call. Editor: only the shop default (a different one is refused with 403, never silently changed).
// Anyone else (viewer, unknown): refused. The caller has already run the write gate, this is a second line.
// `requested` empty (undefined/null/"") means "use the shop default".
export function resolveProvider(role, requested, shopDefault) {
  const fallback = normalizeProvider(shopDefault) || DEFAULT_PROVIDER;
  const asked = requested === undefined || requested === null || requested === "" ? null : normalizeProvider(requested);
  if (requested !== undefined && requested !== null && requested !== "" && !asked) {
    return { provider: null, refusal: { status: 400, message: "Nhà cung cấp AI không hợp lệ. Chọn Gemini hoặc Claude." } };
  }
  if (role === "owner") return { provider: asked || fallback, refusal: null };
  if (role === "editor") {
    if (asked && asked !== fallback) {
      return { provider: null, refusal: { status: 403, message: `Shop đang dùng ${providerLabel(fallback)} để soạn bài. Chỉ Quản trị mới được đổi nhà cung cấp AI.` } };
    }
    return { provider: fallback, refusal: null };
  }
  return { provider: null, refusal: { status: 403, message: "Tài khoản này chưa được dùng AI. Nhờ chủ shop nâng quyền Biên tập." } };
}

// Which providers have a secret set. Booleans only: this object goes to the browser in `read`.
export function aiReadiness(getEnv) {
  return { gemini: Boolean(getEnv(GEMINI_KEY_NAME)), claude: Boolean(getEnv(CLAUDE_KEY_NAME)) };
}

export function modelFor(provider, getEnv) {
  return provider === "claude"
    ? getEnv("STUDIO_CLAUDE_MODEL") || DEFAULT_CLAUDE_MODEL
    : getEnv("STUDIO_GEMINI_MODEL") || DEFAULT_GEMINI_MODEL;
}

export function missingKeyFailure(provider) {
  return provider === "claude"
    ? { status: 503, message: `Chưa cấu hình Claude cho Studio. Chủ shop cần đặt khóa ${CLAUDE_KEY_NAME} và nạp tiền, hoặc chọn Gemini.` }
    : { status: 503, message: `Chưa có khóa Gemini (${GEMINI_KEY_NAME}) cho Studio. Chủ shop cần đặt khóa, hoặc chọn Claude.` };
}

// ---------------------------------------------------------------- request building
// Neutral content: a string, or an array of parts:
//   { type: "text", text } | { type: "image_url", url } | { type: "image_data", mime, data /* base64 */ }
function partsOf(content) {
  return typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
}

export function claudeRequest({ model, system, content, maxTokens }) {
  const blocks = typeof content === "string" ? content : partsOf(content).map((part) => {
    if (part.type === "image_url") return { type: "image", source: { type: "url", url: part.url } };
    if (part.type === "image_data") return { type: "image", source: { type: "base64", media_type: part.mime, data: part.data } };
    return { type: "text", text: part.text };
  });
  return {
    url: "https://api.anthropic.com/v1/messages",
    headers: { "anthropic-version": "2023-06-01", "content-type": "application/json" },
    keyHeader: "x-api-key",
    body: { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: blocks }] },
  };
}

// Only the model name from the environment goes into the URL path, so keep it to plain model-id characters.
export function geminiEndpoint(model) {
  if (typeof model !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(model)) return null;
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

// Gemini cannot be given an arbitrary https image link here (see imagePlan): only inline base64 is built.
// `json: true` asks for a JSON reply (generationConfig.responseMimeType) for the plan and image-analysis calls.
export function geminiRequest({ model, system, content, maxTokens, json = false }) {
  const url = geminiEndpoint(model);
  if (!url) throw new Error("BAD_GEMINI_MODEL");
  const parts = partsOf(content).map((part) => {
    if (part.type === "image_data") return { inlineData: { mimeType: part.mime, data: part.data } };
    if (part.type === "image_url") throw new Error("GEMINI_NO_IMAGE_URL");
    return { text: part.text };
  });
  const generationConfig = { maxOutputTokens: maxTokens + GEMINI_THINKING_HEADROOM };
  if (json) generationConfig.responseMimeType = "application/json";
  return {
    url,
    headers: { "content-type": "application/json" },
    keyHeader: "x-goog-api-key",
    body: { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig },
  };
}

export function providerRequest(provider, args) {
  return provider === "claude" ? claudeRequest(args) : geminiRequest(args);
}

// ---------------------------------------------------------------- response parsing
// Both return { ok, output, truncated, status, message } (output/truncated are empty on failure, status/message on success).
const fail = (status, message) => ({ ok: false, output: "", truncated: false, status, message });
const done = (output, truncated) => ({ ok: true, output, truncated, status: 200, message: "" });

export function parseClaudeResponse(result) {
  const output = Array.isArray(result?.content)
    ? result.content.filter((part) => part && part.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim()
    : "";
  if (!output) return fail(502, "Claude không trả nội dung.");
  return done(output, result?.stop_reason === "max_tokens");
}

const GEMINI_BLOCKED_FINISH = ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"];

function blockedMessage(reason) {
  const tag = typeof reason === "string" && /^[A-Z_]{1,40}$/.test(reason) ? ` (${reason})` : "";
  return `Gemini không trả lời vì bộ lọc an toàn${tag}. Thử nội dung hoặc ảnh khác, hoặc đổi sang Claude.`;
}

export function parseGeminiResponse(result) {
  const block = result?.promptFeedback?.blockReason;
  const candidate = Array.isArray(result?.candidates) ? result.candidates[0] : null;
  if (block && !candidate) return fail(422, blockedMessage(block));
  if (!candidate) return fail(502, "Gemini không trả nội dung.");
  const finish = candidate.finishReason;
  if (GEMINI_BLOCKED_FINISH.includes(finish)) return fail(422, blockedMessage(finish));
  // Parts flagged `thought` are the model's reasoning summary, not the answer.
  const output = Array.isArray(candidate.content?.parts)
    ? candidate.content.parts.filter((part) => part && typeof part.text === "string" && part.thought !== true)
      .map((part) => part.text).join("").trim()
    : "";
  if (!output) {
    return fail(502, finish === "MAX_TOKENS"
      ? "Gemini dùng hết giới hạn độ dài trước khi viết xong. Thử lại với ít món hơn."
      : "Gemini không trả nội dung.");
  }
  return done(output, finish === "MAX_TOKENS");
}

export function parseProviderResponse(provider, result) {
  return provider === "claude" ? parseClaudeResponse(result) : parseGeminiResponse(result);
}

// ---------------------------------------------------------------- error mapping
// Friendly Vietnamese text for a failed Gemini call. Never echoes the upstream body or any key.
export function geminiFailure(status, bodyText) {
  const detail = typeof bodyText === "string" ? bodyText : "";
  // Google answers a wrong key with 400 + API_KEY_INVALID (not 401), so look at the body first.
  if (/API_KEY_INVALID|API key not valid|API key expired/i.test(detail)) {
    return { status: 502, message: `Khóa Gemini của Studio không hợp lệ hoặc hết hạn. Báo chủ shop kiểm tra ${GEMINI_KEY_NAME}, hoặc đổi sang Claude.` };
  }
  if (status === 400 && /FAILED_PRECONDITION/.test(detail)) {
    return { status: 502, message: "Gemini gói miễn phí chưa dùng được cho khóa này (khu vực chưa hỗ trợ hoặc cần bật thanh toán). Báo chủ shop, hoặc đổi sang Claude." };
  }
  if (status === 400) {
    return { status: 502, message: `Gemini từ chối yêu cầu (400): sai yêu cầu hoặc sai tên mô hình. Báo chủ shop kiểm tra STUDIO_GEMINI_MODEL, hoặc đổi sang Claude.` };
  }
  if (status === 401 || status === 403) {
    return { status: 502, message: `Khóa Gemini của Studio sai hoặc bị chặn (${status}). Báo chủ shop kiểm tra ${GEMINI_KEY_NAME}, hoặc đổi sang Claude.` };
  }
  if (status === 404) {
    return { status: 502, message: "Không tìm thấy mô hình Gemini (404). Báo chủ shop kiểm tra STUDIO_GEMINI_MODEL, hoặc đổi sang Claude." };
  }
  if (status === 429) {
    return { status: 429, message: "Gemini báo hết lượt miễn phí hôm nay hoặc gọi quá nhanh (429). Thử lại sau hoặc đổi sang Claude." };
  }
  if (status >= 500) {
    return { status: 502, message: `Gemini đang lỗi hoặc quá tải (${status}). Thử lại sau ít phút, hoặc đổi sang Claude.` };
  }
  return { status: 502, message: `Gemini chưa trả kết quả (mã ${status}). Thử lại sau, hoặc đổi sang Claude.` };
}

export function providerFailure(provider, status, bodyText) {
  return provider === "claude" ? claudeFailure(status, bodyText) : geminiFailure(status, bodyText);
}

// Network trouble before any HTTP status: a timeout (`slow`) or a failed connection.
export function networkFailure(provider, slow, timeoutMs) {
  const name = providerLabel(provider);
  return slow
    ? { status: 504, message: `${name} trả lời quá lâu (hơn ${Math.round(timeoutMs / 1000)} giây). Thử lại, hoặc chọn ít món hơn.` }
    : { status: 502, message: `Không kết nối được tới ${name}. Thử lại sau ít phút.` };
}

// ---------------------------------------------------------------- images
export const GEMINI_URL_REFUSAL = "Link ảnh chỉ dùng được khi chọn Claude. Hãy tải ảnh lên hoặc đổi sang Claude.";
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

// How to hand an image to `provider`.
//   claude + image_path -> "url" (signed link; Claude downloads it)   claude + image_url -> "url"
//   gemini + image_path -> "inline" (this server downloads its OWN storage link, then sends base64)
//   gemini + image_url  -> refusal (never fetch an address a user typed: SSRF)
export function imagePlan(provider, { hasPath, hasUrl }) {
  if (provider === "claude") return { mode: "url", refusal: null };
  if (hasPath) return { mode: "inline", refusal: null };
  if (hasUrl) return { mode: null, refusal: { status: 422, message: GEMINI_URL_REFUSAL } };
  return { mode: null, refusal: { status: 400, message: "Cần ảnh hoặc link ảnh để AI xem." } };
}

// Checks the headers of the download of our own storage image before reading the body.
export function checkImageHeaders(contentType, contentLength) {
  const mime = typeof contentType === "string" ? contentType.split(";")[0].trim().toLowerCase() : "";
  if (!IMAGE_TYPES.includes(mime)) {
    return { ok: false, mime: "", status: 422, message: "Gemini chỉ đọc ảnh JPG, PNG hoặc WebP. Hãy chọn ảnh khác." };
  }
  const size = Number(contentLength);
  if (contentLength !== null && contentLength !== undefined && contentLength !== "" && Number.isFinite(size) && size > IMAGE_MAX_BYTES) {
    return { ok: false, mime: "", status: 413, message: "Ảnh vượt quá 5 MB nên Gemini không đọc được. Hãy chọn ảnh nhỏ hơn." };
  }
  return { ok: true, mime, status: 200, message: "" };
}

// Reads a fetch Response body but stops (returns null) as soon as it passes `max` bytes, even without Content-Length.
export async function readBodyLimited(response, max = IMAGE_MAX_BYTES) {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.length > max ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

export function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// The signed link must point at this project's own Supabase host (checked before the server fetches it).
export function isOwnStorageUrl(link, supabaseUrl) {
  try {
    const target = new URL(link);
    const own = new URL(supabaseUrl);
    return target.protocol === "https:" && target.host === own.host && target.pathname.startsWith("/storage/v1/");
  } catch { return false; }
}
