import { PINNED, sortedCurrencies } from '../shared/fx.mjs';
import { esc, formatRateInput, parseRateInput } from './view.mjs';

// Only draft rows participate in a save, including those hidden by the search.
// Never pass values from untouched rows through the display formatter and back.
export function mountFxSettings(root, { fx, workspaceId, write, current, toast }) {
  const { rates, overrides } = fx;
  const drafts = new Map();
  const search = root.querySelector('#fx-q');
  const list = root.querySelector('#fx-list');
  const error = root.querySelector('#fx-error');
  const save = root.querySelector('#fx-save');
  const status = root.querySelector('#fx-status');
  const reset = root.querySelector('#fx-reset');
  let saving = false;

  function updateState() {
    const n = drafts.size;
    root.dataset.dirty = String(n > 0);
    root.dataset.saving = String(saving);
    save.disabled = saving || !n;
    reset.disabled = saving || !n;
    search.disabled = saving;
    save.textContent = saving ? 'Đang lưu…' : n ? `Lưu tỷ giá (${n})` : 'Lưu tỷ giá';
  }

  function render() {
    const query = search.value.trim();
    const currencies = sortedCurrencies(query).filter(c => c.code !== 'VND');
    const visible = query ? currencies.slice(0, 12) : currencies.filter(({ code }) =>
      PINNED.includes(code) || overrides[code] || drafts.has(code));
    list.innerHTML = visible.map(({ code, name }) => {
      const draft = drafts.get(code);
      const fixed = draft ? draft.fixed : !!overrides[code];
      const auto = rates[code] ? formatRateInput(rates[code]) : '';
      const value = fixed ? (draft?.raw ?? formatRateInput(overrides[code])) : auto;
      const info = auto ? `Tự động · ${esc(auto)} đ` : 'Chưa có tỷ giá tự động';
      return `<div class="fx-row" data-code="${code}">
        <div class="fx-caption"><strong>${code}</strong> <span class="muted small">${esc(name)}</span></div>
        <select id="mode-${code}" class="input" aria-label="Chế độ ${code}" ${saving ? 'disabled' : ''}>
          <option value="auto" ${fixed ? '' : 'selected'}>Tự động</option>
          <option value="fixed" ${fixed ? 'selected' : ''}>Cố định</option>
        </select>
        <input id="fx-${code}" class="input" inputmode="decimal" autocomplete="off"
          aria-label="Số đồng cho 1 ${code}" value="${esc(value)}" placeholder="${fixed ? 'Nhập tỷ giá' : 'Chưa có'}"
          ${!fixed || saving ? 'disabled' : ''}>
        ${fixed || !auto ? `<span class="fx-note small muted">${info}</span>` : ''}
      </div>`;
    }).join('') || '<p class="muted small">Không tìm thấy ngoại tệ. VND luôn bằng 1.</p>';
    updateState();
  }

  function edit(code, fixed, raw) {
    error.textContent = '';
    status.textContent = '';
    const unchanged = fixed ? overrides[code] && parseRateInput(raw) === overrides[code] : !overrides[code];
    if (unchanged) drafts.delete(code);
    else drafts.set(code, { fixed, raw });
    updateState();
  }

  search.addEventListener('input', render);
  list.addEventListener('input', ({ target }) => {
    if (target.tagName !== 'INPUT' || saving) return;
    edit(target.closest('.fx-row').dataset.code, true, target.value);
  });
  list.addEventListener('change', ({ target }) => {
    if (target.tagName !== 'SELECT' || saving) return;
    const code = target.closest('.fx-row').dataset.code;
    const fixed = target.value === 'fixed';
    const value = overrides[code] || rates[code];
    edit(code, fixed, value ? formatRateInput(value) : '');
    render();
    const input = root.querySelector('#fx-' + code);
    if (fixed) { input.focus(); input.select(); }
    else root.querySelector('#mode-' + code)?.focus();
  });
  reset.addEventListener('click', () => {
    drafts.clear();
    status.textContent = error.textContent = search.value = '';
    render();
  });

  save.addEventListener('click', async () => {
    if (saving || !current()) return;
    error.textContent = status.textContent = '';
    const changes = [];
    for (const [code, { fixed, raw }] of drafts) {
      const vndPerUnit = fixed ? parseRateInput(raw) : null;
      if (fixed && (!vndPerUnit || vndPerUnit > Number.MAX_SAFE_INTEGER ||
          parseRateInput(formatRateInput(vndPerUnit)) !== vndPerUnit)) {
        search.value = '';
        render();
        error.textContent = `${code} có tỷ giá không hợp lệ. Nhập số dương với tối đa 6 chữ số thập phân, ví dụ 3.950 hoặc 0,15.`;
        root.querySelector('#fx-' + code).focus();
        return;
      }
      changes.push({ workspaceId, code, vndPerUnit });
    }
    saving = true;
    render();
    // The existing RPC commits one currency at a time. Preserve failed drafts for retry.
    const results = await Promise.allSettled(changes.map(async change => write(change)));
    if (!current()) return;
    const failed = [];
    results.forEach((result, i) => {
      const { code, vndPerUnit } = changes[i];
      if (result.status === 'rejected' || result.value?.code !== code ||
          result.value.vnd_per_unit !== vndPerUnit) {
        failed.push(code);
        return;
      }
      if (vndPerUnit === null) delete overrides[code];
      else overrides[code] = vndPerUnit;
      drafts.delete(code);
    });
    saving = false;
    if (failed.length) {
      search.value = '';
      error.textContent = `Chưa xác nhận lưu ${failed.join(', ')}. Kiểm tra kết nối và bấm Lưu tỷ giá để thử lại.`;
    }
    const count = changes.length - failed.length;
    if (count) status.textContent = `Đã lưu ${count}/${changes.length} tỷ giá cho đơn mới.`;
    render();
    if (!failed.length) toast(status.textContent, 'ok');
  });
  render();
}
