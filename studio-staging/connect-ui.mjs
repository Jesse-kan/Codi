import { labels, publishScope } from "./social.mjs";
let returned;
try {
  const raw = sessionStorage.getItem("codi.connect.return");
  sessionStorage.removeItem("codi.connect.return");
  returned = JSON.parse(raw);
} catch {
  /* Without session storage the start action will stop before redirect. */
}

export function connections(doc, call, canLeave) {
  const el = (id) => doc.getElementById("connect-" + id);
  const channel = el("channel"),
    target = el("target"),
    message = el("message"),
    list = el("list");
  let shop = null, version = 0, busy = false, enabled = [];
  function update() {
    const fb = channel.value === "FB";
    el("label").textContent = fb
      ? "Mã số Fanpage"
      : "Tên tài khoản " + labels[channel.value];
    target.placeholder = fb
      ? "Nhập ID nếu Trang không hiện trong danh sách"
      : "@tenshop";
    target.inputMode = fb ? "numeric" : "text";
    const ready = enabled.includes(channel.value);
    el("submit").disabled = busy || !ready;
    el("setup").textContent = ready
      ? ""
      : "Chưa cấu hình xong " + labels[channel.value] + " trên máy chủ.";
    el("fields").disabled = busy;
  }
  channel.onchange = () => {
    target.value = "";
    update();
  };
  function render(items) {
    list.replaceChildren();
    for (const item of items) {
      const row = doc.createElement("div");
      const title = doc.createElement("strong");
      title.textContent = labels[item.channel] + " · " + item.name + " (" +
        item.account_id + ")";
      const status = doc.createElement("p");
      const expired = item.expires_at !== null &&
        Date.parse(item.expires_at) <= Date.now();
      const broken = expired || item.status === "broken";
      status.textContent = broken
        ? "Cần kết nối lại. " +
          (item.last_error || "Quyền truy cập đã hết hạn.")
        : "Đang hoạt động · kiểm tra lần cuối " +
          new Date(item.checked_at || item.verified_at).toLocaleString(
            "vi-VN",
          ) +
          (item.expires_at
            ? (item.channel === "Threads"
              ? " · tự gia hạn trước "
              : " · hạn đến ") +
              new Date(item.expires_at).toLocaleDateString("vi-VN")
            : "");
      row.append(title, status);
      if (!broken) {
        const posting = doc.createElement("p");
        posting.textContent = item.scopes?.includes(publishScope[item.channel])
          ? "Có quyền tự đăng bài."
          : "Chưa có quyền tự đăng bài. Kết nối lại để cấp quyền.";
        row.append(posting);
      }
      const ws = shop;
      for (
        const [action, label] of [["check", "Kiểm tra lại"], [
          "disconnect",
          "Ngắt kết nối",
        ]]
      ) {
        const button = doc.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = expired && action === "check";
        button.onclick = () => {
          if (busy || shop !== ws) return;
          if (
            action === "disconnect" &&
            !confirm(
              "Ngắt " + item.name +
                " khỏi shop này? Quyền tại Meta và liên kết thủ công vẫn giữ nguyên.",
            )
          ) return;
          run(action, { channel: item.channel, account_id: item.account_id });
        };
        row.append(button);
      }
      list.append(row);
    }
    if (!items.length) list.textContent = "Shop chưa có tài khoản đã xác thực.";
  }
  async function run(action, fields = {}, note = "") {
    const tag = ++version, ws = shop;
    busy = true;
    update();
    message.textContent = "Đang kiểm tra…";
    try {
      if (action !== "list") {
        const response = await call(action, fields, ws);
        if (tag !== version) return;
        if (action === "start") {
          const url = new URL(response.url);
          const host = {
            FB: "www.facebook.com",
            IG: "www.facebook.com",
            Threads: "www.threads.com",
          }[fields.channel];
          if (
            url.origin !== "https://" + host ||
            url.searchParams.get("state") !== response.state
          ) {
            throw Error("Địa chỉ xác thực không hợp lệ.");
          }
          if (!canLeave()) {
            throw Error("Hãy lưu phần đang chỉnh sửa rồi thử lại.");
          }
          sessionStorage.setItem(
            "codi.connect.pending",
            JSON.stringify({
              ws,
              state: response.state,
              until: Date.now() + 600000,
            }),
          );
          location.assign(url.href);
          return;
        }
        note = action === "disconnect"
          ? "Đã ngắt kết nối tại CODI."
          : "Đã xác thực " + response.name + ".";
      }
      const data = await call("list", {}, ws);
      if (tag !== version) return;
      enabled = data.enabled;
      render(data.items);
      message.textContent = note;
    } catch (e) {
      if (tag !== version) return;
      if (action === "finish") return run("list", {}, e.message);
      message.textContent = e.status === 404
        ? "Máy chủ chưa có phần kết nối Meta."
        : e.message;
      if (action === "list") {
        list.replaceChildren();
        enabled = [];
      }
    } finally {
      if (tag === version) {
        busy = false;
        update();
      }
    }
  }
  el("form").onsubmit = (event) => {
    event.preventDefault();
    if (!shop || busy || !enabled.includes(channel.value)) return;
    if (!canLeave()) {
      message.textContent = "Hãy lưu phần đang chỉnh sửa rồi thử lại.";
      return;
    }
    run("start", { channel: channel.value, target: target.value.trim() });
  };
  el("reload").onclick = () => {
    if (!busy && shop) run("list");
  };
  return (ws) => {
    if (ws === shop) return;
    version++;
    shop = ws;
    busy = false;
    enabled = [];
    target.value = "";
    message.textContent = "";
    list.replaceChildren();
    update();
    if (!ws) return;
    const back = returned;
    returned = null;
    if (back?.ws === ws && back.until > Date.now() && back.code) {
      return run("finish", { state: back.state, code: back.code });
    }
    return run(
      "list",
      {},
      back ? "Đã hủy, đổi shop hoặc phiên kết nối hết hạn. Hãy thử lại." : "",
    );
  };
}
if (typeof window !== "undefined") window.codiConnections = connections;
