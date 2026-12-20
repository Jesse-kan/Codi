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
    "threads_basic",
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
