import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { parseRates } from "./parse.ts";

const by = (a: { code: string; vndPerUnit: number }[]) => Object.fromEntries(a.map((r) => [r.code, r.vndPerUnit]));

Deno.test("parseRates: brief fixture", () => {
  const m = by(parseRates({ result: "success", rates: { USD: 1, VND: 25500, CNY: 7.25 } }));
  assertEquals(m, { USD: 25500, VND: 1, CNY: 3517.2414 });
});

Deno.test("parseRates: non-success throws", () => {
  assertThrows(() => parseRates({ result: "error", rates: { USD: 1, VND: 25500 } }));
  assertThrows(() => parseRates(null));
  assertThrows(() => parseRates({ result: "success" }));
});

Deno.test("parseRates: missing / non-positive VND throws", () => {
  assertThrows(() => parseRates({ result: "success", rates: { USD: 1, CNY: 7 } }));
  assertThrows(() => parseRates({ result: "success", rates: { USD: 1, VND: 0 } }));
  assertThrows(() => parseRates({ result: "success", rates: { USD: 1, VND: -5 } }));
  assertThrows(() => parseRates({ result: "success", rates: { USD: 1, VND: "25500" } }));
});

Deno.test("parseRates: bad rates and bad codes are skipped", () => {
  const m = by(parseRates({
    result: "success",
    rates: { USD: 1, VND: 25500, ZER: 0, NEG: -1, NAN: NaN, STR: "7", NUL: null, INF: Infinity, EU: 0.9, EURO: 0.9, eur: 0.9, E1R: 0.9, EUR: 0.85 },
  }));
  assertEquals(Object.keys(m).sort(), ["EUR", "USD", "VND"]);
  assertEquals(m.EUR, 30000);
});

Deno.test("parseRates: rounds to 4 decimals deterministically", () => {
  // 25500 / 8 = 3187.5 exactly; 1/3-style value rounds down, 2/3-style up
  const m = by(parseRates({ result: "success", rates: { USD: 1, VND: 10000, AAA: 3, BBB: 1.5, CCC: 16 } }));
  assertEquals(m.AAA, 3333.3333);
  assertEquals(m.BBB, 6666.6667);
  assertEquals(m.CCC, 625);
  // tie-ish: 1 / 32 * 1 => 0.03125 exactly representable; x*1e4 = 312.5 -> Math.round ties up -> 0.0313
  const t = by(parseRates({ result: "success", rates: { VND: 1, TIE: 32 } }));
  assertEquals(t.TIE, 0.0313);
});
