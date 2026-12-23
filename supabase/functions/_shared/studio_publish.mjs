// Posting to Facebook, Instagram and Threads (pure: `send` and `save` are passed in, so `npm test` runs the real code).
// Rule: a post may be late or need a hand, but never goes out twice. The state is saved BEFORE the one call that makes it
// public, and a lost answer to that call becomes 'unknown', which nothing retries.
import { labels, publishScope } from "./studio_social.mjs";

const graph = "https://graph.facebook.com/v27.0/";
const threads = "https://graph.threads.net/v1.0/";
export const LATE_MS = 3600000;

// Meta answered and did not do it.
class Rejected extends Error {
  constructor(message, code) { super(message); this.code = code; }
}
// No clear answer.
class Lost extends Error {}

export function connectionProblem(channel, item, now = Date.now()) {
  if (!item) return `Chưa kết nối ${labels[channel]}.`;
  if (item.status !== "ok" || (item.expires_at && Date.parse(item.expires_at) <= now)) return `${labels[channel]} cần kết nối lại.`;
  if (!item.scopes?.includes(publishScope[channel])) return `${labels[channel]} chưa cấp quyền đăng bài. Kết nối lại để cấp quyền.`;
  return null;
}

// Threads counts an emoji by its UTF-8 bytes.
export const threadsLength = (text) => [...text].reduce((n, c) =>
  n + (/[\p{Extended_Pictographic}‍️]/u.test(c) || c.length > 1 ? new TextEncoder().encode(c).length : 1), 0);

// What Meta would refuse, said while the owner is still looking at the post.
export function contentProblem(channel, caption, imagePath) {
  if (imagePath && !imagePath.endsWith(".jpg")) return "Tự đăng cần ảnh JPG. Tải lại trang rồi thử lại.";
  if (channel === "IG") {
    if (!imagePath) return "Instagram cần có ảnh mới tự đăng được.";
    if ([...caption].length > 2200) return "Instagram chỉ nhận tối đa 2200 ký tự.";
    if ((caption.match(/#[\p{L}\p{N}_]+/gu) || []).length > 30) return "Instagram chỉ nhận tối đa 30 hashtag.";
  }
  if (channel === "Threads") {
    const length = threadsLength(caption);
    if (length > 500) return `Threads chỉ nhận tối đa 500 ký tự, bài này dài ${length}. Rút gọn hoặc bỏ tự đăng Threads.`;
  }
  return null;
}

function reason(error) {
  const { code } = error;
  if (code === 190) return "Quyền truy cập đã hết hạn. Kết nối lại.";
  if (code === 10 || code >= 200 && code < 300) return "Meta chưa cho phép đăng bài. Kiểm tra quyền rồi kết nối lại.";
  if ([4, 17, 32, 613].includes(code)) return "Đã chạm giới hạn đăng của Meta. Thử lại sau.";
  const detail = typeof error.error_user_msg === "string" ? " " + error.error_user_msg.slice(0, 200) : "";
  return `Meta từ chối bài (mã ${[code, error.error_subcode].filter(Number.isInteger).join("/") || "không rõ"}).${detail}`;
}

async function meta(send, url, token, fields) {
  let response, body;
  try {
    response = await send(url, {
      ...(fields
        ? { method: "POST", body: new URLSearchParams({ ...fields, access_token: token }) }
        : { headers: { Authorization: "Bearer " + token } }),
      redirect: "error", signal: AbortSignal.timeout(20000),
    });
    body = await response.json();
  } catch { throw new Lost(); }
  if (response.ok && body && !body.error) return body;
  const error = body?.error;
  if (!error || response.status >= 500 || error.is_transient || error.code === 1 || error.code === 2) throw new Lost();
  throw new Rejected(reason(error), error.code);
}

const idOf = (value) => {
  if (typeof value !== "string" || !/^\d+(_\d+)?$/.test(value)) throw new Lost();
  return value;
};

// Best effort: the post is already public, a missing link changes nothing.
async function link(send, base, id, field, token) {
  try {
    const value = (await meta(send, `${base}${id}?fields=${field}`, token))[field];
    return typeof value === "string" && value.startsWith("https://") ? value : null;
  } catch { return null; }
}

// `row` is what an earlier run saved for this channel (or null). `save(patch)` must be stored when it resolves; it throws when
// this run no longer owns the post. Returns the last patch to save, or null to try again on the next run.
export async function publish({ channel, account, token, caption, image, row, save, send = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const done = async (base, id, field) => ({ state: "published", remote_id: id, permalink: await link(send, base, id, field, token), error: null });
  const unknown = { state: "unknown", error: "Chưa rõ bài đã lên hay chưa. Mở trang kiểm tra trước khi đăng lại." };

  if (channel === "FB") {
    if (row?.state === "publishing") return unknown;
    await save({ state: "publishing" });
    try {
      const made = image
        ? await meta(send, `${graph}${account}/photos`, token, { url: image, caption })
        : await meta(send, `${graph}${account}/feed`, token, { message: caption });
      return await done(graph, idOf(made.post_id ?? made.id), "permalink_url");
    } catch (error) {
      return error instanceof Rejected ? { state: "failed", error: error.message } : unknown;
    }
  }

  const ig = channel === "IG", base = ig ? graph : threads, field = ig ? "status_code" : "status";
  const status = async (id) => {
    try { return (await meta(send, `${base}${id}?fields=${field}`, token))[field]; }
    catch (error) { if (error instanceof Rejected) throw error; return null; }
  };
  // A lost answer can often be settled: Meta says whether the container was published.
  const settle = async (id) => {
    const now = id ? await status(id).catch(() => null) : null;
    return now === "PUBLISHED" ? { state: "published", error: null } : unknown;
  };
  if (row?.state === "publishing") return settle(row.container_id);

  try {
    let container = row?.state === "container" ? row.container_id : null;
    if (!container) {
      try {
        container = idOf((await meta(send, base + account + (ig ? "/media" : "/threads"), token, ig
          ? { image_url: image, caption }
          : { media_type: image ? "IMAGE" : "TEXT", text: caption, ...(image ? { image_url: image } : {}) })).id);
      } catch (error) {
        if (error instanceof Lost) return null; // nothing is public yet
        throw error;
      }
      await save({ state: "container", container_id: container });
    }
    let ready = false;
    for (let i = 0; i < 8 && !ready; i++) {
      if (i) await wait(4000);
      const now = await status(container);
      if (now === "PUBLISHED") return { state: "published", error: null };
      if (now === "ERROR" || now === "EXPIRED") throw new Rejected(`${labels[channel]} không xử lý được ảnh hoặc nội dung bài.`);
      ready = now === "FINISHED";
    }
    if (!ready) return null;
    await save({ state: "publishing", container_id: container });
    let made;
    try {
      made = idOf((await meta(send, base + account + (ig ? "/media_publish" : "/threads_publish"), token, { creation_id: container })).id);
    } catch (error) {
      if (error instanceof Lost) return settle(container);
      if (error.code === 9007) return { state: "container", container_id: container }; // "media is not ready"
      throw error;
    }
    return await done(base, made, "permalink");
  } catch (error) {
    if (error instanceof Rejected) return { state: "failed", error: error.message };
    throw error;
  }
}

// The saved rows that still count for this version of the post.
export const current = (post, rows) => rows.filter((r) => ["published", "unknown", "publishing"].includes(r.state) || r.revision === post.revision);

// Where the post stands across all its channels. `lines` is the text for Telegram and the post list.
export function outcome(post, rows) {
  const auto = post.auto_accounts || {}, live = current(post, rows);
  const of = (channel) => live.find((r) => r.channel === channel);
  const lines = post.channels.map((channel) => {
    const row = of(channel), name = labels[channel];
    if (row?.state === "published") return `${name}: đã đăng${row.permalink ? " " + row.permalink : ""}`;
    if (row?.state === "unknown" || row?.state === "publishing") return `${name}: chưa rõ đã lên hay chưa, mở trang kiểm tra trước khi đăng lại`;
    return `${name}: cần tự đăng${row?.error ? " (" + row.error + ")" : ""}`;
  });
  return {
    pending: Object.keys(auto).some((channel) => !["published", "unknown", "failed"].includes(of(channel)?.state)),
    complete: post.channels.every((channel) => of(channel)?.state === "published"),
    lines,
  };
}
