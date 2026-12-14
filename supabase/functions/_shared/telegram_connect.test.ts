import { assertEquals } from "jsr:@std/assert@1";
import { handleTelegramTest } from "./telegram_connect.ts";
import type { TelegramTestDeps } from "./telegram_connect.ts";

const WS = "11111111-1111-1111-1111-111111111111";
function mk(over: Partial<{ owner: boolean; chat: string | null; tg: { ok: boolean; status: number; description?: string } }> = {}) {
  const sent: { chatId: string; text: string }[] = [];
  let settingsReads = 0;
  const deps: TelegramTestDeps = {
    isOwner: async () => over.owner ?? true,
    getSettings: async () => { settingsReads++; return { shop_name: "Shop A", telegram_chat_id: over.chat === undefined ? "c1" : over.chat }; },
    telegram: { send: async (chatId, text) => { sent.push({ chatId, text }); return over.tg ?? { ok: true, status: 200 }; } },
  };
  return { deps, sent, reads: () => settingsReads };
}

Deno.test("not owner -> 403 and nothing read or sent", async () => {
  const m = mk({ owner: false });
  assertEquals(await handleTelegramTest({ workspace_id: WS }, m.deps), { status: 403, body: { message: "Không có quyền" } });
  assertEquals([m.sent.length, m.reads()], [0, 0]);
});
Deno.test("no chat id -> 400", async () => {
  for (const chat of [null, "  "]) {
    const m = mk({ chat });
    assertEquals(await handleTelegramTest({ workspace_id: WS }, m.deps), { status: 400, body: { message: "Chưa nhập chat Telegram" } });
    assertEquals(m.sent.length, 0);
  }
});
Deno.test("telegram refusal -> 502", async () => {
  const m = mk({ tg: { ok: false, status: 400, description: "chat not found" } });
  assertEquals(await handleTelegramTest({ workspace_id: WS }, m.deps), { status: 502, body: { message: "Telegram từ chối: chat not found" } });
});
Deno.test("success -> ok:true and message text", async () => {
  const m = mk();
  assertEquals(await handleTelegramTest({ workspace_id: WS }, m.deps), { status: 200, body: { ok: true } });
  assertEquals(m.sent, [{ chatId: "c1", text: "Codi: kết nối Telegram thành công cho shop Shop A" }]);
});
Deno.test("bad workspace_id -> 400", async () => {
  assertEquals((await handleTelegramTest({ workspace_id: "x" }, mk().deps)).status, 400);
});
