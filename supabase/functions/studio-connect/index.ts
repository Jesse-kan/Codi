import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import {
  account,
  authorize,
  durable,
  exchange,
  granted,
  identify,
  needsRefresh,
  open,
  refresh,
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
const publicColumns =
  "channel,account_id,name,verified_at,expires_at,status,last_error,checked_at,scopes";
const labels: Record<string, string> = {
  FB: "Facebook",
  IG: "Instagram",
  Threads: "Threads",
};
async function scopesOf(channel: string, token: string) {
  const cfg = settings(channel);
  const scopes = cfg && await granted(channel, cfg, token);
  return scopes ? { scopes } : {};
}
const until = (seconds: number | null) =>
  seconds === null ? null : new Date(Date.now() + seconds * 1000).toISOString();
const live = () => `expires_at.is.null,expires_at.gt.${now()}`;
async function alert(text: string) {
  const bot = env("STUDIO_TELEGRAM_TOKEN"), chat = env("STUDIO_TELEGRAM_CHAT");
  if (!bot || !chat) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(15000),
    });
    return r.ok;
  } catch {
    return false;
  }
}
type Row = {
  workspace_id: string;
  channel: string;
  account_id: string;
  name: string;
  token_box: string;
  expires_at: string | null;
  status: string;
};
// Daily, from pg_cron: refresh Threads before it lapses, re-verify every
// connection with Meta and tell the admin once when one stops working.
async function upkeep() {
  const { data, error: e } = await db.from("studio_connections").select(
    "workspace_id,channel,account_id,name,token_box,expires_at,status",
  );
  if (e) throw e;
  const out = { ok: 0, refreshed: 0, broken: 0, alerted: 0 };
  for (const row of (data ?? []) as Row[]) {
    const filter = {
      workspace_id: row.workspace_id,
      channel: row.channel,
      account_id: row.account_id,
    };
    const context = [row.workspace_id, row.channel, row.account_id].join(":");
    const patch: Record<string, unknown> = { checked_at: now() };
    let reason = "";
    try {
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
        throw new Unverified("Quyền truy cập đã hết hạn.");
      }
      let token = await open(key, context, row.token_box);
      if (needsRefresh(row.channel, row.expires_at)) {
        const next = await refresh(token);
        token = next.token;
        patch.token_box = await seal(key, context, token);
        patch.expires_at = until(next.expires_in);
        out.refreshed++;
      }
      const expected = row.channel === "FB"
        ? row.account_id
        : account(row.channel, row.name);
      let profile;
      try {
        profile = await verify(row.channel, expected, token);
      } catch {
        // One retry so a brief Meta outage does not flag the account.
        await new Promise((r) => setTimeout(r, 3000));
        profile = await verify(row.channel, expected, token);
      }
      if (profile.id !== row.account_id) {
        throw new Unverified("Mã tài khoản đã thay đổi.");
      }
      Object.assign(patch, {
        status: "ok",
        last_error: null,
        verified_at: now(),
        name: profile.name,
        ...await scopesOf(row.channel, token),
      });
      out.ok++;
    } catch (err) {
      reason = err instanceof Unverified
        ? err.message
        : "Không mở được mã đã lưu.";
      Object.assign(patch, { status: "broken", last_error: reason });
      out.broken++;
    }
    const { error: save } = await db.from("studio_connections").update(patch)
      .match(filter);
    if (save) throw save;
    if (reason && row.status !== "broken") {
      const sent = await alert(
        `CODI: kết nối ${labels[row.channel]} ${row.name} đã ngừng hoạt động.\n` +
          `Lý do: ${reason}\n` +
          "Vào CODI > Cài đặt > Mạng xã hội và bấm kết nối lại.",
      );
      if (sent) out.alerted++;
    }
  }
  return out;
}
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
    const input = await req.json().catch(() => null);
    if (input?.action === "upkeep") {
      const worker = env("STUDIO_WORKER_TOKEN");
      if (!worker || bearer !== worker || !key) {
        return error("Chưa xác thực.", 401);
      }
      return json(await upkeep());
    }
    const { data: identity, error: authError } = await db.auth.getUser(bearer);
    if (authError || !identity.user) return error("Cần đăng nhập lại.", 401);
    const user_id = identity.user.id;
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
      const lasting = await durable(ticket.channel, cfg, grant);
      const profile = await identify(
        ticket.channel,
        ticket.target,
        lasting.token,
      );
      const token_box = await seal(
        key,
        [workspace_id, ticket.channel, profile.id].join(":"),
        profile.token,
      );
      if (!await owner()) return forbidden();
      const { error: save } = await db.from("studio_connections").upsert({
        workspace_id,
        channel: ticket.channel,
        account_id: profile.id,
        name: profile.name,
        token_box,
        verified_at: now(),
        checked_at: now(),
        expires_at: until(lasting.expires_in),
        status: "ok",
        last_error: null,
        scopes: await granted(ticket.channel, cfg, profile.token),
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
        .select("token_box,name,verified_at").match(filter).or(live())
        .maybeSingle();
      if (e) throw e;
      if (!item) return error("Cần kết nối lại.");
      const token = await open(
        key,
        [workspace_id, channel, account_id].join(":"),
        item.token_box,
      );
      let profile;
      try {
        profile = await verify(
          channel,
          channel === "FB" ? account_id : account(channel, item.name),
          token,
        );
        if (profile.id !== account_id) {
          throw new Unverified("Mã tài khoản đã thay đổi. Kết nối lại.");
        }
      } catch (err) {
        if (err instanceof Unverified) {
          await db.from("studio_connections").update({
            status: "broken",
            last_error: err.message,
            checked_at: now(),
          }).match(filter);
        }
        throw err;
      }
      const updated = await db.from("studio_connections").update({
        verified_at: now(),
        checked_at: now(),
        status: "ok",
        last_error: null,
        name: profile.name,
        ...await scopesOf(channel, token),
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
