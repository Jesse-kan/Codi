// Studio price quote: the pure priceQuote() cut out of the real page must give the same numbers as the formula
// the "Thêm món" modal used before (rate default 3700, markup default 150000, sale price rounded to 1000).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../studio-staging/index.html', import.meta.url), 'utf8');

function extractFn(name) {
  const m = new RegExp(`function ${name}\\(`).exec(html);
  assert.ok(m, `function ${name} not found in studio-staging/index.html`);
  let depth = 0;
  for (let j = html.indexOf('{', m.index); j < html.length; j++) {
    if (html[j] === '{') depth++;
    else if (html[j] === '}' && --depth === 0) return html.slice(m.index, j + 1);
  }
  throw new Error('unbalanced braces in ' + name);
}

const priceQuote = vm.runInNewContext(`(${extractFn('priceQuote')})`);

// The formula exactly as handleAddProduct had it before this change.
function oldFormula(rawPrice, cur, settings) {
  const importVnd = Math.round(cur === 'CNY' ? rawPrice * (settings.rate || 3700) : rawPrice);
  const sellVnd = Math.round((importVnd + (settings.markup || 150000)) / 1000) * 1000;
  return { importVnd, sellVnd };
}

test('priceQuote matches the old modal formula for CNY and VND with default and custom settings', () => {
  const settingsList = [{}, { rate: 3700, markup: 150000 }, { rate: 3550, markup: 200000 }, { rate: 0, markup: 0 }, { rate: 3800 }];
  for (const settings of settingsList) {
    for (const cur of ['CNY', 'VND']) {
      for (const raw of [1, 85, 85.5, 129, 280000, 349000, 0.4, 1234.567]) {
        assert.deepEqual({ ...priceQuote(raw, cur, settings) }, oldFormula(raw, cur, settings), `${cur} ${raw} ${JSON.stringify(settings)}`);
      }
    }
  }
});

test('priceQuote worked examples', () => {
  assert.deepEqual({ ...priceQuote(85, 'CNY', { rate: 3700, markup: 150000 }) }, { importVnd: 314500, sellVnd: 465000 });
  assert.deepEqual({ ...priceQuote(280000, 'VND', {}) }, { importVnd: 280000, sellVnd: 430000 });
  assert.deepEqual({ ...priceQuote(85, 'CNY', undefined) }, { importVnd: 314500, sellVnd: 465000 });
});

test('priceQuote does not invent a conversion: USD, unknown currency or a non-number gives null', () => {
  for (const cur of ['USD', 'EUR', '', null, undefined]) assert.equal(priceQuote(10, cur, {}), null, String(cur));
  for (const raw of ['abc', NaN, Infinity, undefined]) assert.equal(priceQuote(raw, 'CNY', {}), null, String(raw));
});

test('the page uses priceQuote for both the live suggestion and the saved product (no second copy of the formula)', () => {
  assert.match(html, /priceQuote\(raw, cur, state\.settings\)/);
  assert.match(html, /priceQuote\(rawPrice, cur, state\.settings\)/);
  assert.equal((html.match(/\* \(state\.settings\.rate \|\| 3700\)/g) || []).length, 0);
});
