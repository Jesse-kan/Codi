// The target is selected before login. Never pick the first returned account.
export class Unverified extends Error {}
const redirect_uri =
  "https://jesse-kan.github.io/Codi/studio-staging/connect.html";
const graph = "https://graph.facebook.com/v27.0";
const facebookLogin = [
  "https://www.facebook.com/v27.0/dialog/oauth",
  graph + "/oauth/access_token",
  graph,
];
const providers = {
  FB: facebookLogin,
  IG: facebookLogin,
  Threads: [
    "https://www.threads.com/oauth/authorize",
    "https://graph.threads.net/oauth/access_token",
    "https://graph.threads.net/v1.0",
    "threads_basic,threads_content_publish",
  ],
};
export function account(channel, value) {
  if (!Object.hasOwn(providers, channel) || typeof value !== "string") {
    throw new Unverified("Chọn tài khoản hợp lệ.");
  }
  const id = value.trim();
  if (channel === "FB") {
    if (!/^[1-9][0-9]{3,23}$/.test(id)) {
      throw new Unverified(
        "Nhập mã số Fanpage, không nhập tên Facebook cá nhân.",
      );
    }
    return id;
  }
  if (
    !/^@?[a-z0-9_]+(?:\.[a-z0-9_]+)*$/i.test(id) ||
    id.replace(/^@/, "").length > 30
  ) {
    throw new Unverified("Nhập tên tài khoản, ví dụ @tenshop.");
  }
  return id.replace(/^@/, "").toLowerCase();
}
export function authorize(channel, settings, state) {
  const [url, , , scope] = providers[channel];
  const args = channel === "Threads"
    ? { scope }
    : { config_id: settings.config };
  return url + "?" +
    new URLSearchParams({
      client_id: settings.id,
      redirect_uri,
      response_type: "code",
      state,
      ...args,
    });
}
async function query(send, url, options) {
  try {
    const r = await send(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (r.ok) {
      const obj = await r.json();
      if (obj && !obj.error) return obj;
    }
  } catch { /* Never log a provider error, URL or body. */ }
  throw new Unverified(
    "Meta chưa xác nhận được. Kiểm tra tài khoản và quyền đã cấp rồi kết nối lại.",
  );
}
export async function exchange(channel, settings, code, send = fetch) {
  const fields = {
    client_id: settings.id,
    client_secret: settings.secret,
    grant_type: "authorization_code",
    redirect_uri,
    code,
  };
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const response = await query(send, providers[channel][1], {
    method: "POST",
    body,
  });
  const data = response.data?.[0] ?? response;
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Unverified("Meta chưa cấp quyền truy cập.");
  }
  return data;
}
const auth = (token) => ({ headers: { Authorization: "Bearer " + token } });
export async function identify(channel, expected, token, send = fetch) {
  if (channel === "FB") {
    const page = await query(
      send,
      graph + "/" + account(channel, expected) + "?fields=id,name,access_token",
      auth(token),
    );
    if (
      page.id !== expected || typeof page.access_token !== "string" ||
      !page.access_token
    ) {
      throw new Unverified(
        "Facebook chưa cấp quyền cho Trang này. Kiểm tra mã và chọn đúng Trang khi kết nối lại.",
      );
    }
    token = page.access_token; // discard the user's token
  }
  return verify(channel, expected, token, send);
}
async function assignedInstagram(expected, token, send) {
  const endpoint = new URL(graph + "/me/assigned_instagram_accounts");
  endpoint.searchParams.set("fields", "id,username");
  endpoint.searchParams.set("limit", "100");
  const cursors = new Set();
  for (let page = 0; page < 20; page++) {
    const result = await query(send, endpoint.href, auth(token));
    if (!Array.isArray(result.data)) break;
    const profile = result.data.find((item) =>
      typeof item?.username === "string" &&
      item.username.toLowerCase() === expected
    );
    if (profile) return profile;
    const after = result.paging?.cursors?.after;
    if (
      !result.paging?.next || typeof after !== "string" || !after ||
      cursors.has(after)
    ) break;
    cursors.add(after);
    endpoint.searchParams.set("after", after);
  }
  throw new Unverified(
    "Không tìm thấy tài khoản Instagram đã chọn trong danh sách Meta cấp cho CODI.",
  );
}
export async function verify(channel, expected, token, send = fetch) {
  const fields = channel === "FB" ? "id,name" : "id,username";
  const profile = channel === "IG"
    ? await assignedInstagram(expected, token, send)
    : await query(
      send,
      providers[channel][2] + "/me?fields=" + fields,
      auth(token),
    );
  const id = profile.id;
  if (
    typeof id !== "string" || !/^\d{1,24}$/.test(id) ||
    (channel === "FB"
      ? id !== expected || typeof profile.name !== "string" || !profile.name
      : account(channel, profile.username) !== expected)
  ) {
    throw new Unverified(
      "Tài khoản Meta trả về không khớp với tài khoản đã chọn.",
    );
  }
  return {
    id,
    name: channel === "FB" ? profile.name : "@" + profile.username,
    token,
  };
}
// The permissions Meta granted to this token, or null when Meta does not answer.
// Meta documents debug_token as GET with both tokens in the query. The URL is never logged.
export async function granted(channel, settings, token, send = fetch) {
  const app = settings.id + "|" + settings.secret;
  const u = new URL(providers[channel][2] + "/debug_token");
  u.search = new URLSearchParams({
    input_token: token,
    access_token: channel === "Threads" ? "TH|" + app : app,
  }).toString();
  try {
    const { data } = await query(send, u.href, {});
    return data?.is_valid === true && Array.isArray(data.scopes)
      ? data.scopes.filter((s) => typeof s === "string")
      : null;
  } catch {
    return null;
  }
}
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (s) => new TextEncoder().encode(s);
const keyFor = (key, usage) =>
  crypto.subtle.importKey("raw", bytes(key), "AES-GCM", false, [usage]);
export async function seal(key, context, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(context) },
    await keyFor(key, "encrypt"),
    encode(token),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(buf)));
}
export async function open(key, context, box) {
  const data = bytes(box);
  const buf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: data.slice(0, 12), additionalData: encode(context) },
    await keyFor(key, "decrypt"),
    data.slice(12),
  );
  return new TextDecoder().decode(buf);
}
const day = 86400;
// Swap the login grant for one that lasts. Returns { token, expires_in } where
// expires_in null means Meta does not expire it (FB Page token from a long-lived
// user token, Instagram system-user token).
export async function durable(channel, settings, grant, send = fetch) {
  const token = grant.access_token;
  const life = Number(grant.expires_in ?? 0);
  if (channel === "IG" && !(life > 0)) return { token, expires_in: null };
  if (channel === "Threads") {
    // Meta documents this exchange as GET only. The URL is never logged.
    const u = new URL("https://graph.threads.net/access_token");
    u.search = new URLSearchParams({
      grant_type: "th_exchange_token",
      client_secret: settings.secret,
      access_token: token,
    }).toString();
    const data = await query(send, u.href, {});
    return long(data);
  }
  const body = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: settings.id,
    client_secret: settings.secret,
    fb_exchange_token: token,
  });
  const data = await query(send, graph + "/oauth/access_token", {
    method: "POST",
    body,
  });
  const out = long(data);
  // A Page token minted from a long-lived user token does not expire.
  return channel === "FB" ? { ...out, expires_in: null } : out;
}
function long(data) {
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Unverified("Meta chưa cấp quyền dài hạn. Kết nối lại.");
  }
  const life = Number(data.expires_in ?? 0);
  return { token: data.access_token, expires_in: life > 0 ? life : null };
}
// Threads tokens last 60 days. Refresh once fewer than 10 days remain; Meta
// only allows it after the token is a day old and before it expires.
export function needsRefresh(channel, expires_at, now = Date.now()) {
  if (channel !== "Threads" || !expires_at) return false;
  const left = Date.parse(expires_at) - now;
  return left > 0 && left < 10 * day * 1000;
}
export async function refresh(token, send = fetch) {
  const u = new URL("https://graph.threads.net/refresh_access_token");
  u.search = new URLSearchParams({
    grant_type: "th_refresh_token",
    access_token: token,
  }).toString();
  return long(await query(send, u.href, {}));
}
