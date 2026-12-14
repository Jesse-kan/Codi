// Pure parser for https://open.er-api.com/v6/latest/USD (no I/O, unit-tested).
export type Rate = { code: string; vndPerUnit: number };

const isPos = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export function parseRates(json: unknown): Rate[] {
  const j = json as { result?: unknown; rates?: Record<string, unknown> } | null;
  if (!j || j.result !== "success") throw new Error("fx source did not report success");
  const rates = j.rates;
  if (!rates || typeof rates !== "object") throw new Error("fx source has no rates");
  const vnd = rates.VND;
  if (!isPos(vnd)) throw new Error("fx source has no usable VND rate");
  const out: Rate[] = [];
  for (const [code, r] of Object.entries(rates)) {
    if (!/^[A-Z]{3}$/.test(code) || !isPos(r)) continue;
    const v = Math.round((vnd / r) * 1e4) / 1e4;
    if (v > 0) out.push({ code, vndPerUnit: v });
  }
  return out;
}
