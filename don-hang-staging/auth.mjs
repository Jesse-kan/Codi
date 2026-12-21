import {
  $,
  app,
  ic,
  google,
  btn,
  row,
  intro,
  note,
  sym,
  back,
} from "./auth-icons.mjs";
import {
  authOptions,
  chooseShop,
  cleanCode,
  checkPassword,
  Notice,
} from "../shared/auth.mjs";

const pendingKey = "codi-pending-google";
const studio = "../studio-staging/";
const home = "./";
const search = new URLSearchParams(location.search);
let createClient,
  client,
  current,
  email = "",
  ticket = "",
  invite,
  shops = [],
  signed = false,
  busy = false;
let remember = true,
  mode = "login",
  otpKind = "",
  preferStudio = search.get("from") === "studio";
const esc = (t) =>
  String(t)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const val = (id) => $(id).value;
const roles = { owner: "Quản trị", editor: "Biên tập", viewer: "Chỉ xem" };
function field(
  id,
  label,
  icon,
  autocomplete,
  type = "text",
  value = "",
  ro = false,
) {
  return (
    '<label class="field" for="' +
    id +
    '">' +
    label +
    '</label><div class="wrap">' +
    ic(icon) +
    '<input required spellcheck="false" autocapitalize="none" id="' +
    id +
    '" autocomplete="' +
    autocomplete +
    '" type="' +
    type +
    '" value="' +
    esc(value) +
    '" ' +
    (ro ? "readonly" : "") +
    (id === "otp" ? ' inputmode="numeric" pattern="[0-9]{6,10}"' : "") +
    (type === "password"
      ? ' class="secret"> <button type="button" aria-label="Hiện mật khẩu" data-eye="' +
        id +
        '">' +
        ic("eye") +
        "</button>"
      : ">") +
    "</div>"
  );
}
const addr = () =>
  field("email", "Email", "mail", "username", "email", email, !!invite);
const pw = () =>
  field("pw", "Mật khẩu", "lock", "current-password", "password");
const pair = () =>
  field("pw", "Mật khẩu mới", "lock", "new-password", "password") +
  field("again", "Xác nhận mật khẩu", "lock", "new-password", "password");
const form = (body, label, gap = true) =>
  '<form method="post">' +
  body +
  '<button class="primary ' +
  (gap ? "gap" : "") +
  '">' +
  label +
  "</button></form>";
const other = () =>
  '<div class="sep">hoặc</div>' +
  btn("google", google + "Tiếp tục với Google", "outline");
const below = (a, label, pre = "") =>
  '<div class="below">' + pre + btn(a, label) + "</div>";
const summary = () =>
  note(
    "<b>" +
      esc(invite.shop) +
      " · " +
      roles[invite.role] +
      "</b>Lời mời dành cho " +
      esc(invite.email),
  );
function view(v) {
  current = v;
  document.body.dataset.view = v;
  $("error").textContent = "";
  let s;
  switch (v) {
    case "login":
      s =
        intro("Chào mừng trở lại", "Đăng nhập để quản lý cửa hàng của bạn.") +
        form(
          addr() +
            pw() +
            '<div class="bar"><label class="check"><input type="checkbox" id="keep" ' +
            (remember ? "checked" : "") +
            ">Ghi nhớ tôi</label>" +
            btn("recover", "Quên mật khẩu?") +
            "</div>",
          "Đăng nhập",
          false,
        ) +
        other() +
        below("invite", "Đăng ký", "Chưa có tài khoản? ") +
        below("first", "Đặt mật khẩu lần đầu");
      break;
    case "invite":
      s =
        back(signed ? "continue" : "login") +
        sym("mail") +
        intro(
          "Đăng ký theo lời mời",
          "Dán mã mời do quản trị viên cửa hàng gửi cho bạn.",
        ) +
        form(field("ticket", "Mã mời", "key", "off"), "Kiểm tra lời mời");
      break;
    case "signup":
      s =
        back("invite") +
        intro("Tạo tài khoản") +
        summary() +
        form(
          field("name", "Họ và tên", "user", "name") + addr() + pair(),
          "Tạo tài khoản",
        ) +
        other() +
        below("existing", "Dùng tài khoản đã có");
      break;
    case "existing":
      s =
        back("signup") +
        intro("Nhận lời mời") +
        summary() +
        form(addr() + pw(), "Đăng nhập và tham gia") +
        other();
      break;
    case "accept":
      s =
        back("invite") +
        intro("Tham gia cửa hàng") +
        summary() +
        btn("accept", "Nhận lời mời", "primary") +
        below("logout", "Dùng tài khoản khác");
      break;
    case "recover":
    case "first":
      s =
        back() +
        sym("key") +
        intro(
          v === "first" ? "Đặt mật khẩu lần đầu" : "Quên mật khẩu?",
          "Nhập email của tài khoản hiện tại để nhận mã xác minh.",
        ) +
        form(addr(), "Gửi mã xác minh");
      break;
    case "verify":
      s =
        back(mode) +
        sym("mail") +
        intro("Xác minh email", "Nhập mã đã gửi đến " + esc(email) + ".") +
        form(field("otp", "Mã xác minh", "key", "one-time-code"), "Xác minh") +
        below("resend", "Gửi lại mã");
      break;
    case "password":
      s =
        sym("key") +
        intro("Đặt mật khẩu mới", "Sử dụng ít nhất 8 ký tự.") +
        form(pair(), "Lưu mật khẩu") +
        below("logout", "Hủy và đăng xuất");
      break;
    case "changed":
      s =
        sym("done") +
        intro(
          "Đã đặt mật khẩu",
          "Từ lần sau, bạn có thể dùng mật khẩu để đăng nhập.",
        ) +
        btn("continue", "Vào CODI", "primary");
      break;
    case "shops":
      s =
        intro(
          shops.length ? "Chọn cửa hàng" : "Chưa tham gia cửa hàng",
          "Bạn đang đăng nhập bằng " + esc(email) + ".",
        ) +
        shops
          .map((w, i) =>
            row(
              "shop-" + i,
              "shop",
              esc(w.shop_name || "Cửa hàng"),
              roles[w.role],
            ),
          )
          .join("") +
        btn("invite", "Nhập mã mời", "outline gap") +
        below("logout", "Đăng xuất");
      break;
    case "retry":
      s =
        intro("Chưa thể mở cửa hàng") +
        btn("continue", "Thử lại", "primary") +
        below("logout", "Đăng xuất");
      break;
    case "offline":
      s =
        intro(
          "Chưa mở được CODI",
          "Kiểm tra kết nối và cho phép trình duyệt lưu dữ liệu trang web.",
        ) + btn("reload", "Tải lại", "primary");
      break;
  }
  app.innerHTML = '<div class="fresh">' + s + "</div>";
  window.scrollTo(0, 0);
  app.querySelector("h1").focus({ preventScroll: true });
}
function message(e) {
  if (e instanceof Notice) return e.message;
  if (e.status === 429) return "Thao tác quá nhanh. Vui lòng đợi rồi thử lại.";
  if (e.code === "42501" || /INVITE_REQUIRED/.test(e.message))
    return "Hãy kiểm tra mã mời và dùng đúng email đã được mời.";
  if (e.code === "email_not_confirmed")
    return "Bạn cần xác minh email trước khi đăng nhập.";
  if (current === "verify")
    return "Mã không hợp lệ hoặc đã hết hạn. Hãy yêu cầu mã mới.";
  if (current === "password")
    return "Chưa lưu được. Hãy thử mật khẩu khác hoặc xác minh lại.";
  if (
    e.code === "invalid_credentials" ||
    (e.status === 400 && ["login", "existing"].includes(current))
  )
    return "Email hoặc mật khẩu chưa đúng.";
  return "Chưa hoàn tất thao tác. Kiểm tra kết nối hoặc thử lại sau.";
}
async function guard(work) {
  if (busy) return;
  busy = true;
  $("error").textContent = "";
  app.inert = true;
  app.setAttribute("aria-busy", "true");
  try {
    await work();
  } catch (e) {
    if (!current) view("offline");
    $("error").textContent = message(e);
    $("error").focus();
  } finally {
    busy = false;
    app.inert = false;
    app.removeAttribute("aria-busy");
    $("splash").hidden = true;
  }
}
async function result(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}
function connect() {
  const options = authOptions();
  options.auth.detectSessionInUrl = false;
  return createClient(
    window.CODI_CLOUD.url,
    window.CODI_CLOUD.publishableKey,
    options,
  );
}
function selectPersistence() {
  const tab = sessionStorage.getItem("codi-session") === "tab";
  if (tab === !remember) return;
  if (remember) sessionStorage.removeItem("codi-session");
  else sessionStorage.setItem("codi-session", "tab");
  client = connect();
}
async function preview(code) {
  const data = await result(
    client.rpc("preview_codi_invite", { ticket: code }),
  );
  if (!data)
    throw new Notice(
      "Mã mời không hợp lệ, đã dùng hoặc đã hết hạn. Hãy xin mã mới.",
    );
  ticket = code;
  invite = data;
  if (!signed) email = data.email;
}
function openShop(w) {
  sessionStorage.removeItem("codi-joined-shop");
  sessionStorage.setItem("codi_active_workspace", w.workspace_id);
  if (remember) localStorage.setItem("codi-last-shop", w.workspace_id);
  location.replace(w.role === "owner" && !preferStudio ? home : studio);
}
async function proceed() {
  signed = true;
  view("retry");
  const { session } = await result(client.auth.getSession());
  if (!session) {
    signed = false;
    return view("login");
  }
  email = session.user.email;
  let chosen = sessionStorage.getItem("codi-joined-shop");
  if (invite) {
    view("accept");
    if (email.toLowerCase() !== invite.email)
      throw new Notice("Email không khớp. Hãy dùng tài khoản đã nhận lời mời.");
    chosen = await result(client.rpc("accept_codi_invite", { ticket }));
    sessionStorage.setItem("codi-joined-shop", chosen);
    ticket = "";
    invite = null;
    view("retry");
  }
  shops = await result(client.rpc("my_studio_workspaces"));
  const w = chooseShop(
    shops,
    chosen ||
      sessionStorage.getItem("codi_active_workspace") ||
      (remember && localStorage.getItem("codi-last-shop")),
    !!chosen,
  );
  if (w) return openShop(w);
  view("shops");
}
async function submit() {
  const v = current;
  if (v === "invite") {
    await preview(cleanCode(val("ticket")));
    return view(signed ? "accept" : "signup");
  }
  if (["login", "existing", "signup", "first", "recover"].includes(v)) {
    if (v === "first" || v === "recover") remember = false;
    selectPersistence();
    email = val("email").trim();
  }
  if (v === "login" || v === "existing") {
    await result(
      client.auth.signInWithPassword({ email, password: val("pw") }),
    );
    return proceed();
  }
  if (v === "signup") {
    checkPassword(val("pw"), val("again"));
    const name = val("name").trim();
    if (!name) throw new Notice("Hãy nhập họ và tên.");
    const data = await result(
      client.auth.signUp({
        email,
        password: val("pw"),
        options: { data: { full_name: name } },
      }),
    );
    if (data.session) return proceed();
    if (data.user?.identities?.length === 0)
      throw new Notice("Nếu đã đăng ký, hãy chọn Dùng tài khoản đã có.");
    otpKind = "signup";
    mode = v;
    return view("verify");
  }
  if (v === "recover" || v === "first") {
    await result(client.auth.resetPasswordForEmail(email));
    otpKind = "recovery";
    mode = v;
    return view("verify");
  }
  if (v === "verify") {
    const data = await result(
      client.auth.verifyOtp({ email, token: val("otp").trim(), type: otpKind }),
    );
    if (!data.session) throw new Notice("Chưa xác minh được email.");
    signed = true;
    if (otpKind === "recovery") {
      sessionStorage.setItem("codi-reset", data.session.user.email);
      return view("password");
    }
    return proceed();
  }
  if (v === "password") {
    checkPassword(val("pw"), val("again"));
    await result(client.auth.updateUser({ password: val("pw") }));
    sessionStorage.removeItem("codi-reset");
    view("changed");
  }
}
async function action(a) {
  if (a === "reload") return location.reload();
  if (a === "logout") {
    await result(client.auth.signOut({ scope: "local" }));
    sessionStorage.removeItem("codi_active_workspace");
    sessionStorage.removeItem("codi-reset");
    sessionStorage.removeItem("codi-joined-shop");
    return location.replace(
      preferStudio ? "auth.html?from=studio" : "auth.html",
    );
  }
  if (a === "continue" || a === "accept") return proceed();
  if (a.startsWith("shop-")) return openShop(shops[Number(a.slice(5))]);
  if (a === "google") {
    selectPersistence();
    sessionStorage.setItem(
      pendingKey,
      JSON.stringify({ ticket, preferStudio, time: Date.now() }),
    );
    await result(
      client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: new URL("auth.html", location.href).href,
          queryParams: { prompt: "select_account" },
        },
      }),
    );
    return;
  }
  if (a === "resend") {
    await result(
      otpKind === "signup"
        ? client.auth.resend({ type: "signup", email })
        : client.auth.resetPasswordForEmail(email),
    );
    $("error").textContent = "Đã yêu cầu mã mới. Kiểm tra email của bạn.";
    return;
  }
  if (["invite", "login"].includes(a)) {
    ticket = "";
    invite = null;
    if (!signed) email = "";
  }
  view(a);
}
document.addEventListener("submit", (e) => {
  e.preventDefault();
  guard(submit);
});
document.addEventListener("change", (e) => {
  if (e.target.id === "keep") remember = e.target.checked;
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || busy) return;
  if (b.dataset.eye) {
    const i = $(b.dataset.eye),
      show = i.type === "password";
    i.type = show ? "text" : "password";
    b.innerHTML = ic(show ? "hide" : "eye");
    b.setAttribute("aria-label", show ? "Ẩn mật khẩu" : "Hiện mật khẩu");
    return;
  }
  if (b.dataset.do) guard(() => action(b.dataset.do));
});
guard(async () => {
  remember = sessionStorage.getItem("codi-session") !== "tab";
  const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
  sessionStorage.removeItem(pendingKey);
  const failed = search.has("error") || location.hash.includes("error=");
  if (pending && (failed || search.has("code")))
    preferStudio = pending.preferStudio;
  history.replaceState(
    null,
    "",
    location.pathname + (preferStudio ? "?from=studio" : ""),
  );
  ({ createClient } = await import(
    "https://esm.sh/@supabase/supabase-js@2.95.3"
  ));
  client = connect();
  if (search.has("code")) {
    view("login");
    if (!pending || Date.now() - pending.time > 600000)
      throw new Notice("Phiên đăng nhập Google đã hết hạn. Hãy thử lại.");
    preferStudio = pending.preferStudio;
    await result(client.auth.exchangeCodeForSession(search.get("code")));
    signed = true;
    view("retry");
    if (pending.ticket) await preview(cleanCode(pending.ticket));
    return proceed();
  }
  const { session } = await result(client.auth.getSession());
  if (session) {
    signed = true;
    email = session.user.email;
    if (!remember && sessionStorage.getItem("codi-reset") === email)
      return view("password");
    if (search.has("invite")) return view("invite");
    return proceed();
  }
  sessionStorage.removeItem("codi-reset");
  sessionStorage.removeItem("codi-joined-shop");
  view("login");
  if (failed)
    throw new Notice(
      "Đăng nhập Google bị hủy hoặc chưa được cấp quyền. Hãy kiểm tra lời mời rồi thử lại.",
    );
});
