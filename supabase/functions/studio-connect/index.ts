import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import {
  account,
  authorize,
  exchange,
  identify,
  open,
  seal,
  Unverified,
  verify,
} from "../_shared/studio_connect.mjs";
const env = (s: string) => Deno.env.get(s)?.trim() || "";
const origin = "https://jesse-kan.github.io";
const headers = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization,apikey,content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) =>
  Response.json(body, { headers, status });
const error = (message: string, status = 400) => json({ message }, status);
const channels = ["FB", "IG", "Threads"];
const uuid = (s: unknown) =>
  typeof s === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s);
const key = env("STUDIO_CONNECT_KEY");
function settings(channel: string) {
  const prefix = "STUDIO_" + channel.toUpperCase();
  const app = channel === "IG" ? "STUDIO_FB" : prefix;
  const id = env(app + "_APP_ID"),
    secret = env(app + "_APP_SECRET"),
    config = env(prefix + "_CONFIG_ID");
  if (
    !/^[\d]+$/.test(id) || !secret ||
    channel !== "Threads" && !/^\d+$/.test(config) ||
    !/^[A-Za-z0-9+/]{43}=$/.test(key)
  ) return null;
  return { id, secret, config };
}
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const publicColumns = "channel,account_id,name,verified_at,expires_at";
const now = () => new Date().toISOString();
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (
    req.method !== "POST" ||
    (req.headers.has("origin") && req.headers.get("origin") !== origin)
  ) return error("Yêu cầu không hợp lệ.", 403);
  try {
    const bearer = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)
      ?.[1];
    if (!bearer) return error("Cần đăng nhập.", 401);
    const { data: identity, error: authError } = await db.auth.getUser(bearer);
    if (authError || !identity.user) return error("Cần đăng nhập lại.", 401);
    const user_id = identity.user.id;
    const input = await req.json().catch(() => null);
    if (!uuid(input?.workspace_id)) return error("Chọn lại shop.");
    const { workspace_id, channel, account_id } = input;
    const action = String(input.action).replace(/^connect:/, "");
    const owner = async () => {
      const result = await db.from("studio_members").select("role").match({
        workspace_id,
        user_id,
      }).maybeSingle();
      return !result.error && result.data?.role === "owner";
    };
    const forbidden = () => error("Chỉ chủ shop được quản lý kết nối.", 403);
    if (!await owner()) return forbidden();
    if (action === "list") {
      const { data, error: e } = await db.from("studio_connections").select(
        publicColumns,
      ).eq("workspace_id", workspace_id).order("verified_at", {
        ascending: false,
      });
      if (e) throw e;
      return json({
        items: data,
        enabled: channels.filter((c) => settings(c)),
      });
    }
    if (action === "finish") {
      if (
        !uuid(input.state) || typeof input.code !== "string" || !input.code ||
        input.code.length > 4096
      ) return error("Phiên xác nhận không hợp lệ.");
      // DELETE RETURNING is a single-use claim, bound to both shop and authenticated owner.
      const { data: ticket, error: e } = await db.from("studio_oauth_pending")
        .delete().match({ workspace_id, user_id, state: input.state })
        .gt("expires_at", now()).select("channel,target").maybeSingle();
      if (e) throw e;
      if (!ticket) {
        return error("Phiên kết nối hết hạn hoặc đã dùng. Bắt đầu lại.");
      }
      const cfg = settings(ticket.channel);
      if (!cfg) return error("Kênh chưa cấu hình xong.", 503);
      const grant = await exchange(ticket.channel, cfg, input.code);
      const profile = await identify(
        ticket.channel,
        ticket.target,
        grant.access_token,
      );
      const token_box = await seal(
        key,
        [workspace_id, ticket.channel, profile.id].join(":"),
        profile.token,
      );
      // Deliberately short connections for staging. Never promise a long-lived grant.
      const ttl = Math.min(
        3600,
        Number(
          ticket.channel === "IG" && grant.expires_in === 0
            ? 3600
            : grant.expires_in ?? 3600,
        ),
      );
      if (!Number.isFinite(ttl) || ttl <= 0) {
        return error("Quyền truy cập hết hạn.");
      }
      if (!await owner()) return forbidden();
      const { error: save } = await db.from("studio_connections").upsert({
        workspace_id,
        channel: ticket.channel,
        account_id: profile.id,
        name: profile.name,
        token_box,
        verified_at: now(),
        expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
      });
      if (save) throw save;
      return json({ name: profile.name });
    }
    if (!channels.includes(channel)) return error("Chọn lại kênh.");
    if (action === "start") {
      const cfg = settings(channel);
      if (!cfg) return error("Cần cấu hình kênh này trên máy chủ.", 503);
      const target = account(channel, input.target);
      const state = crypto.randomUUID();
      const { error: e } = await db.from("studio_oauth_pending").upsert({
        workspace_id,
        user_id,
        channel,
        target,
        state,
        expires_at: new Date(Date.now() + 600000).toISOString(),
      });
      if (e) throw e;
      return json({ url: authorize(channel, cfg, state), state });
    }
    if (typeof account_id !== "string" || !/^\d{1,24}$/.test(account_id)) {
      return error("Tài khoản không hợp lệ.");
    }
    const filter = { workspace_id, channel, account_id };
    if (action === "disconnect") {
      const { error: e } = await db.from("studio_connections").delete().match(
        filter,
      );
      if (e) throw e;
      return json({ ok: true });
    }
    if (action === "check") {
      const { data: item, error: e } = await db.from("studio_connections")
        .select("token_box,name,verified_at").match(filter).gt(
          "expires_at",
          now(),
        ).maybeSingle();
      if (e) throw e;
      if (!item) return error("Cần kết nối lại.");
      const token = await open(
        key,
        [workspace_id, channel, account_id].join(":"),
        item.token_box,
      );
      const profile = await verify(
        channel,
        channel === "FB" ? account_id : account(channel, item.name),
        token,
      );
      if (profile.id !== account_id) {
        return error("Mã tài khoản đã thay đổi. Kết nối lại.");
      }
      const updated = await db.from("studio_connections").update({
        verified_at: now(),
        name: profile.name,
      }).match(filter)
        .eq("verified_at", item.verified_at).select("account_id").maybeSingle();
      if (updated.error || !updated.data) {
        return error("Kết nối đã thay đổi. Tải lại.");
      }
      return json({ name: profile.name });
    }
    return error("Thao tác không hợp lệ.");
  } catch (e) {
    return e instanceof Unverified
      ? error(e.message)
      : error("Không xử lý được kết nối. Vui lòng thử lại.", 503);
  }
});
