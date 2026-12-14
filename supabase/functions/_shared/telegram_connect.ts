// Pure logic of the telegram-test function (owner checks the shop's Telegram chat).
export interface TelegramTestDeps {
  /** true when the caller (by JWT) owns workspaceId, via my_workspaces(). */
  isOwner(workspaceId: string): Promise<boolean>;
  /** shop_settings of the workspace, read with the service role. */
  getSettings(workspaceId: string): Promise<{ shop_name: string | null; telegram_chat_id: string | null } | null>;
  telegram: { send(chatId: string, text: string): Promise<{ ok: boolean; status: number; description?: string }> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleTelegramTest(
  req: { workspace_id?: unknown }, deps: TelegramTestDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const ws = req.workspace_id;
  if (typeof ws !== "string" || !UUID.test(ws)) return { status: 400, body: { message: "Thiếu mã shop" } };
  if (!(await deps.isOwner(ws))) return { status: 403, body: { message: "Không có quyền" } };
  const s = await deps.getSettings(ws);
  const chat = s?.telegram_chat_id?.trim();
  if (!chat) return { status: 400, body: { message: "Chưa nhập chat Telegram" } };
  const r = await deps.telegram.send(chat, `Codi: kết nối Telegram thành công cho shop ${s?.shop_name ?? ""}`.trim());
  if (!r.ok) return { status: 502, body: { message: `Telegram từ chối: ${r.description ?? "không rõ lý do"}` } };
  return { status: 200, body: { ok: true } };
}
