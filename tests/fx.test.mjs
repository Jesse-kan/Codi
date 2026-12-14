import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRENCIES, PINNED, sortedCurrencies, effectiveRate, toVnd } from '../shared/fx.mjs';

test('CURRENCIES is large, unique, well formed', () => {
  assert.ok(CURRENCIES.length >= 140);
  const codes = CURRENCIES.map((c) => c.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const c of CURRENCIES) {
    assert.match(c.code, /^[A-Z]{3}$/);
    assert.ok(c.name && c.name.length > 1);
  }
  for (const c of ['VND', 'CNY', 'USD', 'JPY', 'KRW', 'EUR', 'GBP', 'HKD', 'TWD', 'THB', 'SGD', 'AUD']) {
    assert.ok(codes.includes(c), c);
  }
  assert.equal(CURRENCIES.find((c) => c.code === 'CNY').name, 'Nhân dân tệ (Trung Quốc)');
});

test('sortedCurrencies pins first', () => {
  assert.deepEqual(PINNED, ['VND', 'CNY', 'USD', 'JPY', 'KRW']);
  assert.deepEqual(sortedCurrencies('').slice(0, 5).map((c) => c.code), PINNED);
  assert.equal(sortedCurrencies('').length, CURRENCIES.length);
});

test('sortedCurrencies filters by code and name, case-insensitive', () => {
  const byCode = sortedCurrencies('cny').map((c) => c.code);
  assert.ok(byCode.includes('CNY'));
  assert.ok(byCode.length < 10);
  const byName = sortedCurrencies('nhân dân tệ').map((c) => c.code);
  assert.ok(byName.includes('CNY'));
  assert.deepEqual(sortedCurrencies('zzzz-none'), []);
  // pinned ordering retained inside a filter
  const us = sortedCurrencies('d').map((c) => c.code);
  assert.ok(us.indexOf('VND') < us.indexOf('AUD'));
});

test('sortedCurrencies is diacritics-insensitive', () => {
  assert.ok(sortedCurrencies('nhan dan te').some((c) => c.code === 'CNY'));
});

test('effectiveRate', () => {
  assert.deepEqual(effectiveRate('CNY', { CNY: 3480 }, { CNY: 3650 }), { vndPerUnit: 3650, source: 'override' });
  assert.deepEqual(effectiveRate('CNY', { CNY: 3480 }, {}), { vndPerUnit: 3480, source: 'auto' });
  assert.deepEqual(effectiveRate('VND', {}, {}), { vndPerUnit: 1, source: 'auto' });
  assert.deepEqual(effectiveRate('VND', { VND: 5 }, { VND: 9 }), { vndPerUnit: 1, source: 'auto' });
  assert.deepEqual(effectiveRate('CNY', { CNY: 3480 }, { CNY: 0 }), { vndPerUnit: 3480, source: 'auto' });
  assert.equal(effectiveRate('XXX', {}, {}), null);
});

test('toVnd rounds', () => {
  assert.equal(toVnd(100, 3650), 365000);
  assert.equal(toVnd(1.5, 3481.3), 5222);   // 5221.95
  assert.equal(toVnd(0.5, 1), 1);           // round half up
  assert.equal(toVnd(0, 3650), 0);
});
