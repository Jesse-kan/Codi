// Pure helpers for studio-api (no Deno, no network): role gate, Claude reply parsing, validation.
// Kept as .mjs so `npm test` (Node) can import the very same code the Edge Function runs.

export const CHANNELS = ["IG", "Threads", "FB"];
export const LINES = ["Tuyến Đi Làm", "Tuyến Cafe Cuối Tuần", "Tuyến Tối Giản", "Chưa phân loại"];
export const CURRENCIES = ["CNY", "VND", "USD"];

// ---------------------------------------------------------------- image input
export function imageUrl(value) {
  if (typeof value !== "string" || !value || value.length > 2000) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  return url.href;
}

// ---------------------------------------------------------------- Claude replies
// Claude sometimes wraps JSON in prose or a ``` fence. Take the outermost balanced JSON of the wanted kind.
export function parseModelJson(output, kind) {
  if (typeof output !== "string") return null;
  const open = kind === "array" ? "[" : "{";
  const close = kind === "array" ? "]" : "}";
  const text = output.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const attempts = [text];
  const a = text.indexOf(open);
  const b = text.lastIndexOf(close);
  if (a >= 0 && b > a) attempts.push(text.slice(a, b + 1));
  for (const attempt of attempts) {
    try {
      const value = JSON.parse(attempt);
      if (kind === "array" && Array.isArray(value)) return value;
      if (kind === "array" && value && Array.isArray(value.posts)) return value.posts;
      if (kind === "object" && value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* try the next candidate */ }
  }
  return null;
}

// Friendly Vietnamese text for a failed Anthropic call. Never echoes the upstream body or any key.
export function claudeFailure(status, bodyText) {
  const detail = typeof bodyText === "string" ? bodyText.toLowerCase() : "";
  if (status === 400 && /5 ?mb|exceeds|too large|image.*size/.test(detail)) {
    return { status: 413, message: "Ảnh vượt quá 5 MB nên Claude không đọc được. Hãy chọn ảnh nhỏ hơn." };
  }
  if (status === 400 && /url|download|fetch|image/.test(detail)) {
    return { status: 422, message: "Claude không tải được ảnh từ link này. Hãy chọn ảnh từ máy hoặc dùng link ảnh công khai (kết thúc .jpg, .png, .webp)." };
  }
  if (status === 401 || status === 403) {
    return { status: 502, message: "Khoá Claude của Studio không hợp lệ hoặc hết hạn. Báo chủ shop kiểm tra STUDIO_ANTHROPIC_KEY." };
  }
  if (status === 404) {
    return { status: 502, message: "Không tìm thấy model Claude. Báo chủ shop kiểm tra STUDIO_CLAUDE_MODEL." };
  }
  if (status === 429) {
    return { status: 429, message: "Claude đang giới hạn lượt gọi. Đợi vài phút rồi thử lại." };
  }
  if (status === 529 || status >= 500) {
    return { status: 502, message: "Claude đang quá tải. Thử lại sau ít phút." };
  }
  return { status: 502, message: `Claude chưa trả kết quả (mã ${status}).` };
}

// ---------------------------------------------------------------- generate_plan
function clip(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// `details` may be a string or a flat object of strings (the fields analyze_image returned).
export function cleanDetails(value) {
  if (typeof value === "string") return clip(value, 600) || undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out = {};
  for (const [key, entry] of Object.entries(value).slice(0, 10)) {
    const text = clip(entry, 300);
    if (text && /^[A-Za-z_]{1,40}$/.test(key)) out[key] = text;
  }
  return Object.keys(out).length ? out : undefined;
}

export function cleanProducts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 40).filter((p) => p && typeof p === "object").map((p) => {
    const item = {
      id: clip(p.id, 100), name: clip(p.name, 200),
      price: Number.isFinite(Number(p.price)) ? Number(p.price) : undefined,
      category: clip(p.category, 120), link: clip(p.link, 500),
    };
    const details = cleanDetails(p.details);
    if (details) item.details = details;
    return item;
  }).filter((p) => p.name);
}

export function cleanPosts(value, max = 5) {
  if (!Array.isArray(value)) return [];
  const posts = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const caption = clip(item.caption, 4000);
    if (!caption) continue;
    const channels = [...new Set(Array.isArray(item.channels) ? item.channels.filter((c) => CHANNELS.includes(c)) : [])];
    posts.push({ tuyen_do: clip(item.tuyen_do, 120), caption, channels, suggested_time: "" });
    if (posts.length >= max) break;
  }
  return posts;
}

// ---------------------------------------------------------------- analyze_image
function number(value) {
  const n = typeof value === "string" && /^\d{1,9}(\.\d{1,2})?$/.test(value.trim()) ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e9 ? Math.round(n * 100) / 100 : null;
}

// Validates and trims Claude's analysis. Returns null when nothing usable was recognised.
// A price is kept only when BOTH amount and currency are valid, otherwise it is null (never guessed).
export function cleanAnalysis(raw, lines = LINES) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const price = raw.gia_tren_anh && typeof raw.gia_tren_anh === "object" ? raw.gia_tren_anh : {};
  const amount = number(price.so_tien);
  const currency = typeof price.tien_te === "string" && CURRENCIES.includes(price.tien_te.trim().toUpperCase())
    ? price.tien_te.trim().toUpperCase() : null;
  const kenh = Array.isArray(raw.kenh_goi_y) ? raw.kenh_goi_y : typeof raw.kenh_goi_y === "string" ? [raw.kenh_goi_y] : [];
  const line = clip(raw.tuyen_do, 120);
  const analysis = {
    ten_mon: clip(raw.ten_mon, 120),
    tuyen_do: lines.includes(line) ? line : "Chưa phân loại",
    mau: clip(raw.mau, 80),
    chat_lieu: clip(raw.chat_lieu, 120),
    kieu_dang: clip(raw.kieu_dang, 120),
    mo_ta_ngan: clip(raw.mo_ta_ngan, 400),
    gia_tren_anh: amount !== null && currency ? { so_tien: amount, tien_te: currency } : { so_tien: null, tien_te: null },
    caption_goi_y: clip(raw.caption_goi_y, 1000),
    kenh_goi_y: [...new Set(kenh.filter((c) => CHANNELS.includes(c)))],
  };
  return analysis.ten_mon || analysis.mo_ta_ngan ? analysis : null;
}

// lineNames: the lines this shop offers right now (hidden ones left out). "Chưa phân loại" is always the last choice.
export function analyzeSystem(lineNames = LINES) {
  const list = [...lineNames.filter((name) => name !== "Chưa phân loại"), "Chưa phân loại"];
  return [
    "Bạn là trợ lý của shop thời trang order. Nhìn ảnh sản phẩm và trả DUY NHẤT một đối tượng JSON (không markdown, không giải thích) với đúng các khoá:",
    "ten_mon (tên món ngắn, tiếng Việt), tuyen_do (một trong: " + list.join(" | ") + "), mau, chat_lieu, kieu_dang, mo_ta_ngan (1-2 câu),",
    "gia_tren_anh {so_tien: số hoặc null, tien_te: \"CNY\" | \"VND\" | \"USD\" hoặc null}, caption_goi_y (caption tiếng Việt, chưa ghi giá), kenh_goi_y (mảng, chỉ chọn trong IG, Threads, FB).",
    "QUY TẮC CỨNG về giá: CHỈ điền gia_tren_anh khi thấy chữ số giá hiển thị rõ ràng trong ảnh (ví dụ nhãn ¥85 hoặc 85元). Không thấy rõ thì so_tien và tien_te đều là null.",
    "Tuyệt đối không đoán giá thị trường, không suy ra giá từ kiểu dáng hay thương hiệu. Phần nào không nhìn thấy thì để chuỗi rỗng.",
  ].join("\n");
}

export const ANALYZE_SYSTEM = analyzeSystem();

export function generateInstructions(count, max) {
  const base = count === 1
    ? `Chỉ có 1 món. Soạn đúng ${max} bản nháp khác giọng cho chính món đó (không gom nhóm).`
    : `Gom nhóm thời trang và soạn tối đa ${max} bài từ dữ liệu.`;
  return base + " Trả duy nhất một mảng JSON (không markdown, không giải thích), mỗi phần tử có tuyen_do, caption, channels."
    + " Để suggested_time rỗng. Chỉ dùng IG, Threads, FB."
    + " Trường details của món (nếu có) là thông tin đã phân tích từ ảnh: dùng đúng màu, chất liệu, kiểu dáng đó."
    + " Chỉ nêu giá lấy từ trường price, không tự đặt giá.";
}
