import {labels, links, targets, suggest} from './social.mjs';

export {targets, suggest};
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

function identity(x) {
  return `<span class="social-text"><b>${escape(x.name)}</b><small>${labels[x.channel]} · ${escape(x.url.replace(/^https:\/\/www\./,''))}</small></span>`;
}
function anchor(x) {
  return `<a class="social-link" href="${escape(x.url)}" target="_blank" rel="noopener noreferrer">${identity(x)}<span aria-hidden="true">↗</span></a>`;
}

export function scheduleLinks(items) {
  if (!items?.length) return '';
  try { return '<div class="social-list">' + links(items).map(anchor).join('') + '</div>'; }
  catch { return '<p>Không đọc được liên kết của lịch này.</p>'; }
}

export function picker(draft, directory, readonly) {
  const available = links(directory).filter(x => draft.channels.includes(x.channel));
  if (draft.targetUrls !== undefined && (!Array.isArray(draft.targetUrls) ||
      draft.targetUrls.some(url => !available.some(x => x.url === url)))) {
    return `<div class="social-list">Liên kết đã thay đổi. Kiểm tra lại nơi đăng.
      <button type="button" data-write data-reset-targets="${escape(draft.id)}" class="font-bold text-indigo-700">Bỏ liên kết cũ</button></div>`;
  }
  if (!available.length) return '';
  return `<fieldset class="social-list"><legend>Đăng lên tài khoản nào?</legend>${available.map(x => `
    <label class="social-link"><input type="checkbox" ${readonly ? 'disabled' : ''}
      data-draft="${escape(draft.id)}" data-target-url="${escape(x.url)}"
      ${draft.targetUrls?.includes(x.url) ? 'checked' : ''}>${identity(x)}</label>`).join('')}
    <small>Chọn một hoặc nhiều trang. CODI lưu lịch để bạn đăng thủ công.</small></fieldset>`;
}

export function manager(doc, persist) {
  const el = id => doc.getElementById(id);
  const form = el('social-form'), name = el('social-name'), url = el('social-url');
  const platform = el('social-channel'), feedback = el('social-feedback');
  const list = el('social-list'), submit = el('social-submit'), cancel = el('social-cancel');
  let editing = null, saved = [], workspace = null, busy = false;
  form.addEventListener('input', () => { form.dataset.dirty = 'true'; cancel.hidden = false; });
  function reset() {
    form.dataset.dirty = 'false';
    editing = null;
    name.value = url.value = feedback.textContent = '';
    cancel.hidden = true;
    submit.textContent = 'Thêm liên kết';
  }
  function hint() {
    url.placeholder = {FB:'https://www.facebook.com/tentrang', IG:'https://www.instagram.com/tenshop', Threads:'https://www.threads.com/@tenshop'}[platform.value];
  }
  function draw() {
    el('social-count').textContent = 'Đã lưu ' + saved.length + ' liên kết';
    list.innerHTML = saved.map((x,i) => `<div class="social-row">
      ${anchor(x)}<button type="button" data-edit="${i}">Sửa</button>
      <button type="button" data-remove="${i}">Gỡ</button></div>`).join('');
    for (const btn of list.querySelectorAll('[data-edit]')) btn.onclick = () => {
      if (busy) return;
      if (form.dataset.dirty === 'true' && !window.confirm('Bỏ liên kết đang nhập để sửa liên kết khác?')) return;
      form.dataset.dirty = 'false';
      const x = saved[Number(btn.dataset.edit)];
      editing = x.url;
      platform.value = x.channel;
      hint();
      name.value = x.name;
      url.value = x.url;
      feedback.textContent = '';
      submit.textContent = 'Lưu thay đổi';
      cancel.hidden = false;
      name.focus();
    };
    for (const btn of list.querySelectorAll('[data-remove]')) btn.onclick = () => {
      const x = saved[Number(btn.dataset.remove)];
      if (!busy && window.confirm('Gỡ ' + x.name + ' (' + x.url + ')? Lịch đã duyệt vẫn giữ liên kết cũ.'))
        commit(saved.filter(item => item !== x), 'Đã gỡ liên kết.');
    };
  }
  async function commit(items, message) {
    if (busy) return;
    busy = true;
    const ws = workspace;
    const previousLength = saved.length;
    el('social-fields').disabled = true;
    feedback.textContent = 'Đang lưu…';
    try {
      const next = links(items);
      if (!await persist(next) || ws !== workspace) return;
      saved = next;
      draw();
      if (items.length >= previousLength || (editing && !next.some(x => x.url === editing))) reset();
      feedback.textContent = message;
    } catch (e) {
      if (ws === workspace) feedback.textContent = e.message;
    } finally {
      busy = false;
      el('social-fields').disabled = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const x = {channel:platform.value, name:name.value, url:url.value};
    return commit(editing ? saved.map(y => y.url === editing ? x : y) : [...saved,x], 'Đã lưu liên kết.');
  };
  cancel.onclick = reset;
  platform.onchange = hint;
  return function render(ws, owner, ready, shopName, items) {
    el('social-panel').hidden = !owner;
    if (ws !== workspace || !owner) {
      workspace = ws;
      reset();
      platform.value = 'FB';
      hint();
    }
    el('social-shop').textContent = owner ? shopName : '';
    form.hidden = !ready;
    el('social-unavailable').hidden = ready;
    saved = owner ? links(items) : [];
    draw();
  };
}

if (typeof window !== 'undefined') window.social = { manager, suggest, targets, scheduleLinks, picker };
