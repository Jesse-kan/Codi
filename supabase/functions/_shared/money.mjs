// Pure money logic shared by owner page, customer page and Edge Function.
// calcItemTotals / buildTransferNote / VietQR generator are moved from index.html unchanged.

function removeDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .trim();
}

export function itemSubtotalVnd(it, rate) {
  const qty = Math.max(1, parseInt(it.qty, 10) || 1);
  const unit = Math.max(0, parseFloat(it.unitPrice) || 0);
  const ship = Math.max(0, parseFloat(it.shipFee) || 0);
  const feeVal = Math.max(0, parseFloat(it.feeVal) || 0);

  const baseVnd = (unit * qty + ship) * rate;
  const profitVnd = it.feeType === 'pct'
    ? (baseVnd * feeVal) / 100
    : feeVal * qty;
  const subtotalVnd = Math.round(baseVnd + profitVnd);
  return { baseVnd: Math.round(baseVnd), profitVnd: Math.round(profitVnd), subtotalVnd };
}

/** Lowest deposit a shop can ask for, in percent of the order total. Also enforced in SQL (_min_deposit_pct). */
export const MIN_DEPOSIT_PCT = 10;

/** Smallest accepted deposit in dong: MIN_DEPOSIT_PCT of the total, rounded up (integer math, mirrors SQL). */
export function minDeposit(total) {
  return Math.floor((total * MIN_DEPOSIT_PCT + 99) / 100);
}

export function depositFor(total, pct) {
  if (!Number.isInteger(pct) || pct < MIN_DEPOSIT_PCT || pct > 100) throw new RangeError('DEPOSIT_PCT');
  return pct === 100 ? total : Math.max(minDeposit(total), Math.round(total * pct / 100));
}

export function checkDepositAmount(total, amount) {
  const min = minDeposit(total);
  return amount >= min ? { ok: true } : { ok: false, shortBy: min - amount };
}

export function settlementAmount({ salePrice, depositPaid, vnShip }) {
  if (vnShip === null || vnShip === undefined) throw new Error('VN_SHIP_REQUIRED');
  return salePrice - depositPaid + vnShip;
}

export function transferNote(orderCode, customerName, prefix) {
  const cleanName = removeDiacritics(customerName || '').toUpperCase().slice(0, 18);
  return `${prefix || 'COC'} ${orderCode}${cleanName ? ' ' + cleanName : ''}`.trim();
}

// ==================== LOCAL VIETQR (NAPAS 247 / EMVCO) GENERATOR ====================
export const BANK_BINS = {
  VCB: '970436',
  TCB: '970407',
  MB: '970422',
  ACB: '970416',
  BIDV: '970418',
  ICB: '970415',
  VPB: '970432',
  TPB: '970423',
  STB: '970403',
  VBA: '970405',
  VIB: '970441',
  HDB: '970437',
  SHB: '970443',
  MSB: '970426',
  OCB: '970448',
  SEAB: '970440',
  EIB: '970431',
  LPB: '970449',
  NAB: '970428',
  VCCB: '970454',
  CAKE: '546034',
  UBANK: '546035',
  VIETBANK: '970433',
  BAB: '970409',
  ABB: '970425',
  KLB: '970452',
  PGB: '970430',
  BVB: '970438',
  SGICB: '970400',
  VAB: '970427',
  NCB: '970419',
  PVCB: '970412',
  WVN: '970457',
  SHBVN: '970424'
};

function emvTlv(tag, val) {
  const s = String(val || '');
  return tag + String(s.length).padStart(2, '0') + s;
}


function crc16Ccitt(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= (str.charCodeAt(i) << 8);
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildVietQrPayload(bankId, accountNumber, amount, addInfo) {
  const bin = BANK_BINS[String(bankId || '').trim().toUpperCase()];
  const cleanAcc = String(accountNumber || '').replace(/\s+/g, '');
  if (!bin || !cleanAcc) return '';

  const roundedAmt = Math.max(0, Math.round(Number(amount) || 0));
  const cleanNote = removeDiacritics(addInfo || '').slice(0, 50);

  const consumerInfo = emvTlv('00', bin) + emvTlv('01', cleanAcc);
  const merchantAccount =
    emvTlv('00', 'A000000727') +
    emvTlv('01', consumerInfo) +
    emvTlv('02', 'QRIBFTTA');

  let payload = '';
  payload += emvTlv('00', '01');
  payload += emvTlv('01', roundedAmt > 0 ? '12' : '11');
  payload += emvTlv('38', merchantAccount);
  payload += emvTlv('53', '704');
  if (roundedAmt > 0) {
    payload += emvTlv('54', String(roundedAmt));
  }
  payload += emvTlv('58', 'VN');
  if (cleanNote) {
    payload += emvTlv('62', emvTlv('08', cleanNote));
  }
  payload += '6304';
  payload += crc16Ccitt(payload);
  return payload;
}

export function vietQrPayload({ bankId, accountNumber, amount, note }) {
  return buildVietQrPayload(bankId, accountNumber, amount, note);
}
