import test from 'node:test';
import assert from 'node:assert/strict';
import { periods, metrics } from '../don-hang-staging/finance.mjs';
import { createOrdersApi } from '../don-hang-staging/orders-api.mjs';

const empty = { sales: [], journal: [], payments: [] };
test('Vietnam month, seven-day and year boundaries', () => {
  const now = new Date('2025-12-31T17:01:00Z');
  assert.deepEqual(
    periods(now).map((x) => x.slice(1)),
    [
      ['2026-01-01', '2026-01-01'],
      ['2025-12-26', '2026-01-01'],
      ['2026-01-01', '2026-01-01'],
      ['2025-12-01', '2025-12-31'],
    ],
  );
  assert.equal(periods(new Date('2024-03-01T00:00:00Z'))[3][2], '2024-02-29');
});
test('confirmed payments are cash only, completing an order adds its gross margin once', () => {
  const payments = [
    { date: '2026-01-01', amount: 100, kind: 'deposit' },
    { date: '2026-01-02', amount: 150, kind: 'settlement' },
  ];
  const before = metrics({ ...empty, payments });
  const after = metrics({ ...empty, payments, sales: [{ total: 220, cost: 180 }] });
  assert.equal(before.revenue, 0);
  assert.equal(before.received, 250);
  assert.equal(after.revenue, 220);
  assert.equal(after.gross, 40);
  assert.equal(after.received, 250);
});
test('inventory and owner flows do not change profit, expenses can produce a loss', () => {
  const journal = [
    [0, 300, 200],
    [1, 200],
    [2, 55],
    [3, 150],
    [4, 70],
    [5, 50],
    [11, 60],
  ].map(([c, value, cost = 0]) => ({ c, value, cost, date: '2025-12-31' }));
  const m = metrics({ ...empty, journal });
  assert.equal(m.revenue, 300);
  assert.equal(m.cost, 200);
  assert.equal(m.profit, -20);
  assert.equal(m.net, 555 - 330);
  assert.equal(m.parts['Vận chuyển'], 50);
  assert.equal(m.sales.length, 1);
  assert.equal(metrics(empty).profit, 0);
});
test('unknown cost never appears as zero cost', () => {
  assert.throws(() => metrics({ ...empty, sales: [{ total: 230, cost: null }] }), /giá vốn/);
});
test('wrong shop and missing write receipts fail before success', async () => {
  const calls = [];
  const client = {
    rpc: async (name, args) => {
      if (name === 'my_workspaces') return { data: [{ workspace_id: 'a' }] };
      calls.push([name, args]);
      return { data: null };
    },
  };
  const api = createOrdersApi({ client });
  await assert.rejects(api.financeReport('b', '2026-01-01', '2026-01-03'), { code: 'WORKSPACE_CHANGED' });
  assert.equal(calls.length, 0);
  await assert.rejects(api.saveFinanceEntry('a', { version: 0, id: 'entry' }), { code: 'ENTRY_CONFLICT' });
  assert.equal(calls[0][1].p_workspace, 'a');
  assert.equal(calls[0][1].p_id, 'entry');
});
