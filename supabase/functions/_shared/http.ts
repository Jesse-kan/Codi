// Shared wiring helpers for Edge Function entrypoints (not unit-tested; no secrets logged).
export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: corsHeaders });
}

export async function telegramSend(chatId: string, text: string) {
  const token = Deno.env.get("STUDIO_TELEGRAM_TOKEN") || "";
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    let description: string | undefined;
    if (!res.ok) description = (await res.json().catch(() => ({})))?.description;
    return { ok: res.ok, status: res.status, description };
  } catch {
    return { ok: false, status: 0, description: "không kết nối được Telegram" };
  }
}
