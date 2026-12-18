// Money in whole VND. Date boundaries are inclusive Vietnam calendar days.
export function periods(now = new Date()) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now);
  const first = today.slice(0, 8) + '01';
  const offset = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
  const last = offset(first, -1);
  return [
    ['Hôm nay', today, today],
    ['7 ngày qua', offset(today, -6), today],
    ['Tháng này', first, today],
    ['Tháng trước', last.slice(0, 8) + '01', last],
  ];
}
const when = (d) => d.slice(8) + '/' + d.slice(5, 7),
  fmtDate = (d) => when(d) + '/' + d.slice(0, 4);
const pc = (a, b) =>
  b > 0 ? ((100 * a) / b).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + '%' : 'Chưa có';
const amount = (n) => (n > 0 ? '+' : '') + money(n);
const cashCats = [
  'Bán ngoài đơn',
  'Bổ sung vốn',
  'Thu khác',
  'Nhập hàng',
  'Quảng cáo',
  'Vận chuyển',
  'Đóng gói',
  'Phí sàn',
  'Mặt bằng',
  'Nhân sự',
  'Chi vận hành khác',
  'Rút vốn',
];
const expense = (c) => c >= 4 && c <= 10;

export function metrics({ sales: orders, payments, journal }) {
  const sales = orders.map((o) => ({
    ...o,
    name: [o.name, o.desc].filter(Boolean).join(' · ') + (o.estimated ? ' (ngày tạm tính)' : ''),
    action: 'order:' + encodeURIComponent(o.id),
  }));
  const ledger = payments.map((p) => ({
    ...p,
    name: (p.kind === 'deposit' ? 'Tiền cọc' : 'Tất toán') + ' · ' + p.name,
    desc: p.desc || 'Khách lẻ',
    action: 'order:' + encodeURIComponent(p.id),
  }));
  const parts = {};
  const imported = orders.some((o) => o.estimated) || payments.some((p) => p.imported);
  if (sales.some((o) => !Number.isSafeInteger(o.total) || !Number.isSafeInteger(o.cost) || o.cost < 0))
    throw Error('Có đơn thiếu giá bán hoặc giá vốn hợp lệ. Hãy kiểm tra đơn trước khi tính lãi.');
  journal.forEach((e, i) => {
    const name = cashCats[e.c],
      action = 'entry:' + i;
    ledger.push({ date: e.date, name, desc: e.note || 'Ghi tay', amount: e.c < 3 ? e.value : -e.value, action });
    if (e.c === 0) sales.push({ date: e.date, name, desc: e.note, total: e.value, cost: e.cost, action });
    if (expense(e.c)) parts[name] = (parts[name] || 0) + e.value;
  });
  const total = (a, fn) =>
      a.reduce((n, x) => {
        const sum = n + fn(x);
        if (!Number.isSafeInteger(sum)) throw Error('Số tiền vượt phạm vi tính chính xác. Hãy chọn kỳ ngắn hơn.');
        return sum;
      }, 0),
    sort = (x, y) => y.date.localeCompare(x.date);
  const revenue = total(sales, (x) => x.total),
    cost = total(sales, (x) => x.cost),
    gross = revenue - cost,
    opex = total(Object.values(parts), (x) => x);
  const received = total(ledger, (x) => Math.max(x.amount, 0)),
    spent = total(ledger, (x) => Math.max(-x.amount, 0));
  return {
    imported,
    ledger: ledger.sort(sort),
    sales: sales.sort(sort),
    revenue,
    cost,
    gross,
    opex,
    profit: gross - opex,
    received,
    spent,
    net: received - spent,
    parts,
  };
}
const money = (n) => Math.round(n).toLocaleString('vi-VN') + ' đ',
  esc = (v) =>
    String(v ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
const paths = {
  bag: 'M4 7h16l1 14H3L4 7ZM8 10V6a4 4 0 1 1 8 0v4',
  right: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  check: 'm4 12 5 5L20 6',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.3',
  date: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4m-8 8 2 2 4-4',
};
function icon(k, n = 21) {
  return (
    '<svg aria-hidden="true" width="' +
    n +
    '" height="' +
    n +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[k] +
    '"/></svg>'
  );
}
const ic = (k, c = '') => '<span class="ic ' + c + '">' + icon(k) + '</span>';
paths.wallet = 'M20 9V6H5a2 2 0 0 1 0-4h13v4M3 4v15q0 2 2 2h15v-5m1-6h-5a3 3 0 0 0 0 6h5ZM16 13h.1';
paths.income = 'M18 6 6 18M6 7v11h11';
paths.outgo = 'M6 18 18 6M7 6h11v11';
paths.chart = 'M4 20V10m6 10V4m6 16v-7m5 7H2';
const btn = (a, title, iconName = '', type = 'primary') =>
  '<button type="button" class="btn ' +
  type +
  '" data-a="' +
  a +
  '">' +
  (iconName ? icon(iconName, 18) : '') +
  title +
  '</button>';
const arrow = () => icon('right', 17);
function row(a, symbol, title, hint = '', end = arrow()) {
  return (
    '<button type="button" class="row" data-a="' +
    a +
    '">' +
    symbol +
    '<span class="grow"><b>' +
    esc(title) +
    '</b>' +
    (hint ? '<small>' + esc(hint) + '</small>' : '') +
    '</span>' +
    end +
    '</button>'
  );
}
const title = (t, sub = '', action = '') =>
  '<div class="title bar"><div class="grow"><h1>' +
  t +
  '</h1>' +
  (sub ? '<small>' + esc(sub) + '</small>' : '') +
  '</div>' +
  action +
  '</div>';
const group = (t, content, a = '', label = 'Xem tất cả') =>
  '<section class="group"><div class="bar"><h2>' +
  t +
  '</h2>' +
  (a ? '<button type="button" class="link" data-a="' + a + '">' + label + arrow() + '</button>' : '') +
  '</div><div class="panel">' +
  content +
  '</div></section>';
const empty = (t, h) => '<div class="empty">' + ic('check', 'mint') + '<strong>' + t + '</strong>' + h + '</div>';
const bill = (k, v, major = false) =>
  `<div class="bill ${major ? 'major' : ''}"><span>${k}</span><strong>${v}</strong></div>`;
const signed = (n) => `<b class="${n >= 0 ? 'pos' : 'neg'}">${amount(n)}</b>`;
const ledgerRow = (x) =>
  row(
    x.action,
    ic(x.amount > 0 ? 'income' : 'outgo', x.amount > 0 ? 'mint' : 'peach'),
    x.name,
    when(x.date) + ' · ' + x.desc,
    `<span class="end">${signed(x.amount)}</span>`,
  );
const finEmpty = (t) => empty(t, 'Chọn kỳ khác hoặc thêm một giao dịch.');
function summary(m) {
  const { profit, revenue, gross } = m;
  const fill = Math.max(0, Math.min(100, revenue ? (profit * 100) / revenue : 0));
  return `<section class="metric"><div class="bar"><button class="grow" data-a="explain"><span class="flex">Lợi nhuận ước tính ${icon('info', 16)}</span><span class="amt">${money(profit)}</span><small>${m.sales.length} lượt bán trong kỳ</small></button>
 <button class="meter" data-a="explain" aria-label="Biên lợi nhuận ${pc(profit, revenue)}"><svg aria-hidden="true" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="none" stroke="#ffffff30" stroke-width="7"/><circle cx="50" cy="50" r="45" fill="none" stroke="${profit < 0 ? '#ffbfa8' : '#88f2d3'}" stroke-width="7" pathLength="100" stroke-dasharray="${profit < 0 && revenue ? Math.min(100, (-profit * 100) / revenue) : fill} 100"/></svg>
 <b>${revenue ? pc(profit, revenue) : 'Chưa có'}</b><small>Biên lãi</small></button></div>
 <div class="split"><button data-a="fin:2"><small>Doanh thu</small><b>${money(revenue)}</b></button><button data-a="explain"><small>Lãi gộp · ${pc(gross, revenue)}</small><b>${money(gross)}</b></button></div></section>`;
}
function cashFlow(m) {
  const max = Math.max(1, m.received, m.spent);
  const line = (t, n, c, i) =>
    `<button class="full" data-a="ledger:${i}"><span class="bar">${t}<b>${money(n)}</b></span><span class="rail"><i style="background:${c};width:${(n * 100) / max}%"></i></span></button>`;
  return `<div class="flowbar">${line('Tiền vào', m.received, '#239f81', 1)}${line('Tiền ra', m.spent, '#ee9464', 2)}<div class="bar net">Thu trừ chi ${signed(m.net)}</div></div>`;
}
function allocation(m) {
  const series = [
    ['Giá vốn', m.cost, '#6954d6', 'fin:2'],
    ['Chi vận hành', m.opex, '#ee9967', 'expenses'],
    ['Lợi nhuận', m.profit, '#1b9e81', 'explain'],
  ];
  const base = Math.max(1, m.revenue, m.cost + m.opex);
  return (
    '<div class="segs"><div class="rail">' +
    series.map(([k, v, c]) => `<i style="background:${c};flex:${Math.max(v, 0) / base}"></i>`).join('') +
    '</div>' +
    series
      .map(
        ([k, v, c, a]) =>
          `<button class="bar" data-a="${a}"><span class="flex"><span class="dot" style="background:${c}"></span>${k}</span><b>${money(v)}</b>${arrow()}</button>`,
      )
      .join('') +
    (m.profit < 0 ? '<small>Chi phí vượt doanh thu. Thanh trên thể hiện cơ cấu chi phí.</small>' : '') +
    '</div>'
  );
}
function finOverview(m) {
  return `<div class="reportgrid"><div>${summary(m)}${group('Dòng tiền', cashFlow(m), 'ledger:0', 'Sổ thu chi')}</div>
 <div>${group('Từ doanh thu đến lãi', allocation(m), 'explain', 'Cách tính')}${group('Giao dịch gần đây', m.ledger.slice(0, 4).map(ledgerRow).join('') || finEmpty('Chưa có giao dịch'), 'ledger:0')}</div></div>`;
}
function finLedger(m, ledgerMode) {
  const filtered = m.ledger.filter((x) => [true, x.amount > 0, x.amount < 0][ledgerMode]);
  return `<div class="pane"><section class="panel">${cashFlow(m)}</section>
 <div class="bar group"><h2>Sổ thu chi</h2><label><select id="ledgerType" aria-label="Lọc thu chi">${['Tất cả', 'Tiền vào', 'Tiền ra'].map((x, i) => `<option value="${i}" ${i === ledgerMode ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>
 <p class="small" style="margin:7px 0 12px">Bấm để sửa khoản ghi tay hoặc mở đơn gốc. Tiền cọc đã xác nhận tự vào sổ.</p>
 <section class="panel">${filtered.map(ledgerRow).join('') || finEmpty('Chưa có giao dịch')}</section></div>`;
}
function finSales(m) {
  return `<div class="pane"><div class="panel"><div class="cardsum"><div><small>Doanh thu</small><b>${money(m.revenue)}</b></div><div><small>Giá vốn</small><b>${money(m.cost)}</b></div></div>
 <div class="cardsum"><div><small>Lãi gộp</small><b>${money(m.gross)}</b></div><div><small>Biên lãi gộp</small><b>${pc(m.gross, m.revenue)}</b></div></div></div>
 <p class="small" style="margin-top:15px">Lãi gộp từng lượt bán bằng giá bán trừ giá vốn, chưa trừ chi phí vận hành chung.</p>
 ${group('Lãi theo lượt bán', m.sales.map((x) => row(x.action, ic('bag'), x.name, when(x.date) + ' · ' + money(x.total), '<span class="end">' + signed(x.total - x.cost) + '<small>' + pc(x.total - x.cost, x.total) + '</small></span>')).join('') || finEmpty('Chưa có doanh thu'), 'expenses', 'Xem chi phí')}</div>`;
}

export async function homeFinance(el, api, ws) {
  const [, start, end] = periods()[2];
  try {
    const m = metrics(await api.financeReport(ws, start, end));
    el.textContent =
      'Doanh thu ' + money(m.revenue) + ' · ' + (m.profit < 0 ? 'Lỗ ' : 'Lãi ') + money(Math.abs(m.profit));
  } catch {
    el.textContent = 'Mở báo cáo để kiểm tra dữ liệu';
  }
}
export function mountFinance(host, api, ws, toast) {
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<link rel="stylesheet" href="./finance.css"><div id="app"></div><dialog id="dialog" aria-labelledby="dt"><div class="sheetbar bar"><h2 id="dt"></h2><button class="close" data-a="close" aria-label="Đóng">✕</button></div><form id="form"><div class="sheetbody"><div class="stack" id="body"></div></div><div id="foot" class="sheetfoot"></div></form></dialog>
`;
  const $ = (id) => root.getElementById(id),
    D = $('dialog'),
    F = $('form');
  const ranges = periods(),
    TODAY = ranges[0][1];
  let [, from, to] = ranges[2],
    ledgerMode = 0,
    filter = 0,
    snapshot,
    submit,
    dirty = false,
    saving = false,
    seq = 0;
  const shop = () => snapshot;
  const rangeName = () => ranges.find((r) => r[1] === from && r[2] === to)?.[0] || 'Tùy chọn';
  function finance() {
    const m = metrics(snapshot),
      time = from === to ? fmtDate(to) : when(from) + ' đến ' + fmtDate(to);
    return `<div class="fin"><div class="fin-head"><button class="link" data-a="go:0">${arrow()}Hôm nay</button><button class="period" data-a="range">${icon('date', 17)}${rangeName()}${icon('down', 16)}</button></div>
 ${title('Tài chính', time, btn('record', 'Ghi thu chi', 'plus'))}
 <div class="sections" role="tablist">${['Tổng quan', 'Sổ thu chi', 'Lãi theo đơn'].map((t, i) => `<button role="tab" aria-selected="${filter === i}" data-a="fin:${i}">${t}</button>`).join('')}</div>
 ${m.imported ? info('Có đơn nhập cũ. Nếu thiếu ngày hoàn tất, dùng ngày tạo. Tiền vào theo ngày ghi nhận trên CODI.') : ''}
 ${[finOverview, finLedger, finSales][filter](m, ledgerMode)}
 <button class="linked" data-a="refresh">Tải lại sổ thu chi</button><button class="linked" data-a="explain">${icon('info', 16)} Đơn hoàn tất mới được tính doanh thu</button></div>`;
  }
  const info = (t) => '<div class="info">' + t + '</div>';
  const input = (n, t, v = '', attrs = '') =>
    '<label>' + t + '<input name="' + n + '" id="in-' + n + '" value="' + esc(v) + '" ' + attrs + '></label>';
  const num = (n, t, v, min = 0, max = 999999999) =>
    input(n, t, v, 'type="number" required inputmode="numeric" min="' + min + '" max="' + max + '"');
  function sheet(t, content, action = '', fn = null) {
    dirty = false;
    submit = fn;
    $('dt').textContent = t;
    $('body').innerHTML = content + '<div role="alert" id="err" style="color:#a42e49" hidden></div>';
    $('foot').innerHTML = action ? '<button type="submit" class="btn primary">' + action + '</button>' : '';
    if (!D.open) D.showModal();
    D.querySelector('.sheetbody').scrollTop = 0;
    D.querySelector('.close').focus({ preventScroll: true });
  }
  function fail(t) {
    $('err').textContent = t;
    $('err').hidden = false;
    $('err').scrollIntoView({ block: 'nearest' });
  }
  function canLeave() {
    return !saving && (!dirty || confirm('Bỏ những thay đổi chưa lưu?'));
  }
  F.oninput = () => {
    dirty = true;
    $('err').hidden = true;
  };
  F.onsubmit = (e) => {
    e.preventDefault();
    if (!submit) return;
    const x = Object.fromEntries(new FormData(F));
    for (const k in x) x[k] = x[k].trim();
    if ([...F.querySelectorAll('[required]:not(:disabled)')].some((el) => !el.value.trim()))
      return fail('Vui lòng điền đủ thông tin.');
    if (!saving) submit(x);
  };
  D.oncancel = (e) => {
    if (!canLeave()) e.preventDefault();
  };
  D.onclick = (e) => {
    if (e.target === D) {
      const r = D.getBoundingClientRect();
      if ((e.clientY < r.top || e.clientX < r.left || e.clientX > r.right || e.clientY > r.bottom) && canLeave())
        D.close();
    }
  };
  function explain() {
    const m = metrics(snapshot);
    sheet(
      'Cách tính lãi',
      info('Kỳ báo cáo · ' + fmtDate(from) + ' đến ' + fmtDate(to)) +
        '<div>' +
        bill('Doanh thu', money(m.revenue)) +
        bill('Trừ giá vốn', money(m.cost)) +
        bill('Lãi gộp', money(m.gross), true) +
        bill('Trừ chi vận hành', money(m.opex)) +
        bill('Lợi nhuận ước tính', money(m.profit), true) +
        bill('Biên lợi nhuận', pc(m.profit, m.revenue), true) +
        '</div>' +
        info(
          'Biên lợi nhuận = lợi nhuận ước tính ÷ doanh thu × 100%. Khi doanh thu bằng 0, chưa tính được biên.',
        ) +
        '<small>Doanh thu gồm đơn hoàn tất và giao dịch bán ngoài đơn. Giá vốn bằng giá bán trừ lãi đã lưu trên đơn. Phí ship VN thu hộ chỉ vào dòng tiền. Chưa tính thuế và trả hàng.</small>' +
        '<small>Tiền cọc, vốn góp và tiền vay chỉ làm tăng tiền trong sổ. Chi nhập hàng chỉ làm giảm tiền trong sổ. Chi vận hành ghi nhận theo ngày chi.</small>' +
        btn('expenses', 'Xem chi vận hành', 'chart', 'line'),
    );
  }
  function expenses() {
    const m = metrics(snapshot),
      parts = Object.entries(m.parts).sort((a, b) => b[1] - a[1]);
    sheet(
      'Chi vận hành',
      info('Tổng chi trong kỳ<br><b class="money">' + money(m.opex) + '</b>') +
        (parts
          .map(
            ([name, v]) =>
              `<div><div class="bar"><strong>${name}</strong><b>${money(v)} · ${pc(v, m.opex)}</b></div><div class="rail"><i style="background:#ee9967;width:${(100 * v) / m.opex}%"></i></div></div>`,
          )
          .join('') || '<small>Chưa có chi phí vận hành trong kỳ này.</small>') +
        '<small>Không gồm chi nhập hàng và tiền chủ shop rút ra.</small>' +
        btn('record', 'Ghi chi phí', 'plus') +
        btn('ledger:2', 'Xem tất cả tiền ra', 'outgo', 'line'),
    );
  }
  function dates() {
    const attr = 'type="date" min="2000-01-01" max="' + TODAY + '" required';
    sheet(
      'Kỳ báo cáo',
      '<div class="rangeChoices">' +
        ranges
          .map(([t, a, b], i) => btn('rangePick:' + i, t, '', from === a && to === b ? 'primary' : 'line'))
          .join('') +
        '</div><div class="pair">' +
        input('start', 'Từ ngày', from, attr) +
        input('end', 'Đến ngày', to, attr) +
        '</div>' +
        info('Theo giờ Việt Nam, gồm cả hai ngày đã chọn. Tối đa 366 ngày.'),
      'Xem báo cáo',
      (x) => {
        if (x.start > x.end) return fail('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');
        if (Date.parse(x.end) - Date.parse(x.start) > 365 * 86400000) return fail('Chọn tối đa 366 ngày.');
        changeDates(x.start, x.end);
      },
    );
  }
  function entry(index = -1) {
    const s = shop(),
      old = s.journal[index],
      isIn = old?.c < 3,
      id = old?.id ?? crypto.randomUUID();
    const catOptions = (incoming, c) =>
      cashCats
        .map((v, k) =>
          k < 3 === incoming ? `<option value="${k}" ${c === k ? 'selected' : ''}>${v}</option>` : '',
        )
        .join('');
    sheet(
      old ? 'Sửa giao dịch' : 'Ghi thu chi',
      `<div class="modeChoice"><label><input type="radio" name="kind" value="in" ${isIn ? 'checked' : ''}><span>${icon('income', 18)}Ghi thu</span></label><label><input type="radio" name="kind" value="out" ${isIn ? '' : 'checked'}><span class="cost">${icon('outgo', 18)}Ghi chi</span></label></div>` +
        input(
          'value',
          'Số tiền (đ)',
          old?.value ?? '',
          'type="number" min="1" max="9999999999" required inputmode="numeric" placeholder="Nhập số tiền"',
        ) +
        '<div class="chips" style="margin-bottom:0">' +
        [50000, 100000, 500000].map((n) => `<button type="button" data-val="${n}">${money(n)}</button>`).join('') +
        '</div>' +
        `<label>Phân loại<select id="cat" name="cat">${catOptions(isIn, old?.c ?? 4)}</select></label>` +
        '<div id="extraCost">' +
        num('cost', 'Giá vốn món đã bán (đ)', old?.c === 0 ? old.cost : '', 0, 9999999999) +
        '</div><div id="effect" class="manual-note" aria-live="polite"></div>' +
        input(
          'date',
          'Ngày giao dịch',
          old?.date ?? to,
          'type="date" min="2000-01-01" max="' + TODAY + '" required',
        ) +
        input('note', 'Ghi chú', old?.note ?? '', 'placeholder="Tùy chọn" maxlength="100"') +
        (old ? btn('remove:' + index, 'Xóa giao dịch này', '', 'danger') : ''),
      old ? 'Lưu thay đổi' : 'Lưu giao dịch',
      (x) => {
        const c = +x.cat,
          record = { c, value: +x.value, date: x.date, note: x.note, cost: c === 0 ? +x.cost : 0 };

        return save({ ...record, id, version: old?.version ?? 0 }, false);
      },
    );
    function effect() {
      const c = +$('cat').value,
        n = +$('in-value').value || 0,
        delta = c === 0 ? n - Number($('in-cost').value) : expense(c) ? -n : 0;
      $('extraCost').hidden = c !== 0;
      $('in-cost').disabled = c !== 0;
      const msg =
        c === 0
          ? 'Chỉ ghi doanh số chưa có trong Đơn hàng. Nhập giá vốn để tính lãi.'
          : expense(c)
            ? 'Khoản này được trừ vào lợi nhuận trong kỳ.'
            : c === 3
              ? 'Chỉ ghi tiền ra. Giá vốn được trừ khi bán hàng.'
              : 'Chỉ thay đổi dòng tiền, không tính vào doanh thu hay lợi nhuận.';
      $('effect').innerHTML =
        msg +
        (n > 0
          ? '<br><b>Tiền ' + (c < 3 ? 'vào ' : 'ra ') + money(n) + ' · Ảnh hưởng lãi ' + amount(delta) + '</b>'
          : '');
    }
    F.querySelectorAll('[name="kind"]').forEach(
      (el) =>
        (el.onchange = () => {
          const incoming = el.value === 'in';
          $('cat').innerHTML = catOptions(incoming, incoming ? 0 : 4);
          effect();
        }),
    );
    F.querySelectorAll('[data-val]').forEach(
      (el) =>
        (el.onclick = () => {
          $('in-value').value = el.dataset.val;
          dirty = true;
          effect();
        }),
    );
    $('cat').onchange = effect;
    $('in-value').oninput = effect;
    $('in-cost').oninput = effect;
    effect();
  }
  function render() {
    $('app').innerHTML = finance();
  }
  function changeDates(a, b) {
    from = a;
    to = b;
    dirty = false;
    D.close();
    load();
  }
  async function load() {
    const n = ++seq;
    $('app').innerHTML = info('Đang tải sổ thu chi…');
    try {
      const data = await api.financeReport(ws, from, to);
      if (n !== seq || !host.isConnected) return;
      snapshot = data;
      render();
      scrollTo(0, 0);
    } catch (e) {
      if (n !== seq || !host.isConnected) return;
      $('app').innerHTML =
        info('Không tải được báo cáo. ' + esc(e.message)) +
        btn('refresh', 'Thử lại') +
        btn('range', 'Đổi kỳ báo cáo');
    }
  }
  async function save(record, remove) {
    if (saving) return;
    saving = true;
    F.inert = true;
    try {
      await api.saveFinanceEntry(ws, record, remove);
      if (!host.isConnected) return;
      dirty = false;
      D.close();
      if (!remove && (record.date < from || record.date > to)) from = to = record.date;
      ledgerMode = 0;
      filter = filter === 1 ? 1 : 0;
      toast(remove ? 'Đã xóa giao dịch.' : 'Đã lưu giao dịch.', 'ok');
      await load();
    } catch (e) {
      fail(
        e.code === 'ENTRY_CONFLICT'
          ? 'Giao dịch đã thay đổi hoặc đã được ghi. Đóng và tải lại sổ trước khi sửa tiếp.'
          : e.message,
      );
    } finally {
      F.inert = false;
      saving = false;
    }
  }
  root.addEventListener('change', (e) => {
    if (e.target.id === 'ledgerType') {
      ledgerMode = +e.target.value;
      render();
    }
  });
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a || saving) return;
    const [cmd, arg] = a.split(':'),
      i = Number(arg);
    switch (cmd) {
      case 'close':
        if (canLeave()) D.close();
        break;
      case 'go':
        location.hash = '/hom-nay';
        break;
      case 'order':
        location.hash = '/don/' + arg;
        break;
      case 'range':
        dates();
        break;
      case 'rangePick':
        changeDates(...ranges[i].slice(1));
        break;
      case 'explain':
        explain();
        break;
      case 'expenses':
        expenses();
        break;
      case 'record':
        entry();
        break;
      case 'entry':
        entry(i);
        break;
      case 'remove': {
        const old = snapshot.journal[i];
        sheet(
          'Xóa giao dịch?',
          info(esc(cashCats[old.c]) + ' · ' + money(old.value) + ' · ' + fmtDate(old.date)),
          'Xác nhận xóa',
          () => save(old, true),
        );
        break;
      }
      case 'ledger':
        ledgerMode = i;
        filter = 1;
        D.close();
        render();
        scrollTo(0, 0);
        break;
      case 'fin':
        filter = i;
        ledgerMode = 0;
        render();
        break;
      case 'refresh':
        load();
        break;
    }
  });
  return load();
}
