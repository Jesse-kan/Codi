export function authOptions(storage = globalThis.sessionStorage) {
  const auth = { flowType: "pkce" };
  if (storage?.getItem("codi-session") === "tab") {
    auth.storage = storage;
    auth.storageKey = "codi-tab-auth";
  }
  return { auth };
}
export function chooseShop(shops, preferred, strict = false) {
  return (
    shops.find((s) => s.workspace_id === preferred) ??
    (!strict && shops.length === 1 ? shops[0] : null)
  );
}
export class Notice extends Error {}
export function cleanCode(raw) {
  const code = raw.trim().replace(/[\s-]/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(code))
    throw new Notice(
      "Mã mời chưa đúng. Hãy dán đầy đủ mã quản trị viên đã gửi.",
    );
  return code;
}
export function checkPassword(password, confirmation) {
  if (password.length < 8) throw new Notice("Mật khẩu cần ít nhất 8 ký tự.");
  if (password !== confirmation) throw new Notice("Hai mật khẩu chưa khớp.");
}
