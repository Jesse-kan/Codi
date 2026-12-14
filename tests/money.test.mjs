import test from 'node:test';
import assert from 'node:assert/strict';
import {
  itemSubtotalVnd, minDeposit, depositFor, checkDepositAmount,
  settlementAmount, transferNote, vietQrPayload, BANK_BINS,
} from '../shared/money.mjs';

test('minDeposit rounds up (Review Focus 3)', () => {
  assert.equal(minDeposit(1230001), 615001);
  assert.equal(minDeposit(1230000), 615000);
});

test('depositFor', () => {
  assert.equal(depositFor(1230000, 50), 615000);
  assert.equal(depositFor(1230001, 50), 615001);
  assert.equal(depositFor(1230000, 70), 861000);
  assert.equal(depositFor(1230000, 100), 1230000);
  assert.equal(depositFor(1230001, 100), 1230001);
});

test('depositFor rejects bad pct', () => {
  for (const p of [49, 101, 50.5, 70.1, NaN, '60', null, undefined, -50]) {
    assert.throws(() => depositFor(1000, p), (e) => e instanceof RangeError && /DEPOSIT_PCT/.test(e.message));
  }
});

test('depositFor never below ceil(total/2) for pct 50 and never above total', () => {
  for (let t = 0; t <= 5000; t++) {
    assert.ok(depositFor(t, 50) >= Math.ceil(t / 2), `total ${t}`);
  }
  for (const t of [1, 3, 999999, 1230001, 7777777, 123456789]) {
    for (let p = 50; p <= 100; p++) {
      const d = depositFor(t, p);
      assert.ok(d >= Math.ceil(t / 2) && d <= t, `total ${t} pct ${p}`);
    }
  }
});

test('checkDepositAmount', () => {
  assert.deepEqual(checkDepositAmount(1230000, 600000), { ok: false, shortBy: 15000 });
  assert.deepEqual(checkDepositAmount(1230000, 615000), { ok: true });
  assert.deepEqual(checkDepositAmount(1230001, 615000), { ok: false, shortBy: 1 });
});

test('settlementAmount', () => {
  assert.equal(settlementAmount({ salePrice: 1230000, depositPaid: 615000, vnShip: 30000 }), 645000);
  assert.equal(settlementAmount({ salePrice: 1000, depositPaid: 500, vnShip: 0 }), 500);
  assert.throws(() => settlementAmount({ salePrice: 1, depositPaid: 1, vnShip: null }), /VN_SHIP_REQUIRED/);
  assert.throws(() => settlementAmount({ salePrice: 1, depositPaid: 1 }), /VN_SHIP_REQUIRED/);
});

test('transferNote', () => {
  assert.equal(transferNote('CD-0142', 'Lê Thị Lan'), 'COC CD-0142 LE THI LAN');
  assert.equal(transferNote('CD-0142', ''), 'COC CD-0142');
  assert.equal(transferNote('CD-0142', 'Đỗ Văn A', 'TT'), 'TT CD-0142 DO VAN A');
});

test('itemSubtotalVnd (same formula as index.html calcItemTotals)', () => {
  assert.deepEqual(
    itemSubtotalVnd({ qty: 2, unitPrice: 100, shipFee: 10, feeType: 'pct', feeVal: 10 }, 3500),
    { baseVnd: 735000, profitVnd: 73500, subtotalVnd: 808500 });
  assert.deepEqual(
    itemSubtotalVnd({ qty: 3, unitPrice: 50, shipFee: 0, feeType: 'fixed', feeVal: 20000 }, 3650),
    { baseVnd: 547500, profitVnd: 60000, subtotalVnd: 607500 });
  // defaults: qty<1 -> 1, junk -> 0
  assert.deepEqual(
    itemSubtotalVnd({ qty: 0, unitPrice: 'x', shipFee: -5, feeType: 'fixed', feeVal: 0 }, 1),
    { baseVnd: 0, profitVnd: 0, subtotalVnd: 0 });
});

test('vietQrPayload matches frozen output of index.html generator', () => {
  assert.equal(
    vietQrPayload({ bankId: 'MB', accountNumber: '0123456789', amount: 615000, note: 'COC CD0142' }),
    '00020101021238540010A00000072701240006970422011001234567890208QRIBFTTA530370454066150005802VN62140810COC CD014263043854');
  assert.equal(vietQrPayload({ bankId: 'ZZZ', accountNumber: '1', amount: 1, note: '' }), '');
  assert.equal(BANK_BINS.MB, '970422');
});
