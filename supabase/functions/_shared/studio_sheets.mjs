// One scheduled post -> one Google Sheets row, through the shop's own Apps Script web app (no n8n).
// Pure module (fetch is passed in) so `npm test` runs the code the Edge Function runs.
// Every message here is shown to the shop owner in the post list: plain words, never the address or the key.

export class SheetError extends Error {}

const HOST = "script.google.com";

export function isAppsScript(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === HOST && /\/exec$/.test(u.pathname);
  } catch { return false; }
}

export async function sendToSheet(row, { url, token, fetch: call = fetch, timeoutMs = 25000 }) {
  // Checked first: the key must never be posted to an address that is not the Apps Script web app.
  if (!isAppsScript(url)) {
    throw new SheetError("Địa chỉ cầu nối Sheets không phải Apps Script (cần link script.google.com kết thúc bằng /exec).");
  }
  let response, raw;
  try {
    response = await call(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Apps Script cannot read request headers, so the key travels in the body (HTTPS).
      body: JSON.stringify({ ...row, token }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    raw = await response.text();
  } catch {
    throw new SheetError("Google Sheets không trả lời kịp. App sẽ tự thử lại.");
  }
  if (!response.ok) throw new SheetError(`Google Sheets trả lỗi ${response.status}.`);
  let body;
  try { body = JSON.parse(raw); } catch {
    // Apps Script answers 200 with an HTML page when access is not "Anyone" or the script crashed.
    throw new SheetError("Apps Script trả về trang web thay vì kết quả. Kiểm tra quyền truy cập phải là \"Bất kỳ ai\".");
  }
  if (body?.status === "ok") return;
  if (body?.code === "bad_token") throw new SheetError("Mã bí mật của Sheets không khớp với Supabase.");
  if (body?.code === "busy") throw new SheetError("Google Sheets đang bận. App sẽ tự thử lại.");
  throw new SheetError("Google Sheets chưa xác nhận đã ghi.");
}
