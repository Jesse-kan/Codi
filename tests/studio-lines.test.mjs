// Studio "tuyến đồ" per shop: the pure helpers in _shared/studio_lines.mjs (used by studio-api) and the copy
// inlined in studio-staging/index.html must agree, and the page must build its form, chips and manager from
// state.settings.lines instead of three hard-coded names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import {
  DEFAULT_LINES, UNSORTED, cleanLines, resolveLines, renameLine, visibleLineNames,
} from '../supabase/functions/_shared/studio_lines.mjs';
import { analyzeSystem, cleanAnalysis } from '../supabase/functions/_shared/studio_ai.mjs';

const names = (lines) => lines.map((l) => l.name);

test('a shop with no saved lines gets the three old lines, so old products still match', () => {
  assert.deepEqual(names(resolveLines({ settings: {}, products: [] })), DEFAULT_LINES);
  assert.deepEqual(names(resolveLines(null)), DEFAULT_LINES);
  assert.ok(resolveLines({ settings: {}, products: [] }).every((l) => l.hidden === false));
});

test('a product whose line is outside the saved list adds that line instead of losing its label', () => {
  const state = { settings: { lines: [{ name: 'Đồ Ngủ', hidden: false }] }, products: [{ line: 'Nội Y' }, { line: UNSORTED }, { line: 'Đồ Ngủ' }, { line: 'nội y' }] };
  assert.deepEqual(names(resolveLines(state)), ['Đồ Ngủ', 'Nội Y']);
});

test('"Chưa phân loại" is never a line of its own', () => {
  assert.deepEqual(names(resolveLines({ settings: {}, products: [{ line: UNSORTED }] })), DEFAULT_LINES);
  for (const bad of ['Chưa phân loại', 'chưa PHÂN loại']) {
    assert.equal(cleanLines([{ name: bad }]).ok, false, bad);
  }
});

test('cleanLines rejects empty, duplicate (any case), over-long names and more than 30 lines', () => {
  assert.equal(cleanLines([{ name: '   ' }]).ok, false);
  assert.equal(cleanLines([{ name: 'A' }, { name: 'a' }]).ok, false);
  assert.equal(cleanLines([{ name: 'x'.repeat(121) }]).ok, false);
  assert.equal(cleanLines([{ name: 'x'.repeat(120) }]).ok, true);
  assert.equal(cleanLines(Array.from({ length: 31 }, (_, i) => ({ name: 'L' + i }))).ok, false);
  assert.equal(cleanLines(Array.from({ length: 30 }, (_, i) => ({ name: 'L' + i }))).ok, true);
  assert.equal(cleanLines('nope').ok, false);
  assert.equal(cleanLines([null]).ok, false);
});

test('cleanLines trims, collapses spaces and keeps a boolean hidden flag', () => {
  const r = cleanLines([{ name: '  Đồ   Ngủ ', hidden: 1 }, { name: 'Nội Y' }]);
  assert.deepEqual(r.lines, [{ name: 'Đồ Ngủ', hidden: true }, { name: 'Nội Y', hidden: false }]);
});

test('hidden lines are not offered to the AI and an unknown or hidden line becomes "Chưa phân loại"', () => {
  const lines = [{ name: 'Đồ Ngủ', hidden: false }, { name: 'Nội Y', hidden: true }];
  const shown = visibleLineNames(lines);
  assert.deepEqual(shown, ['Đồ Ngủ']);
  const prompt = analyzeSystem(shown);
  assert.match(prompt, /Đồ Ngủ/);
  assert.doesNotMatch(prompt, /Nội Y/);
  assert.doesNotMatch(prompt, /Tuyến Đi Làm/);
  assert.match(prompt, /Chưa phân loại/);
  const raw = { ten_mon: 'Áo', tuyen_do: 'Đồ Ngủ' };
  assert.equal(cleanAnalysis(raw, shown).tuyen_do, 'Đồ Ngủ');
  assert.equal(cleanAnalysis({ ...raw, tuyen_do: 'Nội Y' }, shown).tuyen_do, UNSORTED);
  assert.equal(cleanAnalysis({ ...raw, tuyen_do: 'Tuyến Đi Làm' }, shown).tuyen_do, UNSORTED);
  // old callers (no list) keep the old three lines
  assert.equal(cleanAnalysis({ ...raw, tuyen_do: 'Tuyến Tối Giản' }).tuyen_do, 'Tuyến Tối Giản');
});

test('renameLine renames the line and only the products on it', () => {
  const state = {
    settings: { lines: [{ name: 'A', hidden: false }, { name: 'B', hidden: true }] },
    products: [{ id: 1, line: 'A' }, { id: 2, line: 'B' }, { id: 3, line: UNSORTED }],
    drafts: [{ id: 'd', line: 'A' }],
  };
  const r = renameLine(state, 'A', 'Áo Mới');
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines, [{ name: 'Áo Mới', hidden: false }, { name: 'B', hidden: true }]);
  assert.deepEqual(r.products.map((p) => p.line), ['Áo Mới', 'B', UNSORTED]);
  assert.equal(state.products[0].line, 'A', 'input is not mutated');
  assert.equal(renameLine(state, 'A', 'b').ok, false, 'name already used');
  assert.equal(renameLine(state, 'A', 'Chưa phân loại').ok, false);
  assert.equal(renameLine(state, 'A', '  ').ok, false);
  assert.equal(renameLine(state, 'Z', 'Q').ok, false, 'unknown line');
  assert.equal(renameLine(state, 'A', 'a').ok, true, 'changing only the case of its own name is fine');
});

test('two shops keep independent lists even when a line has the same name', () => {
  const a = resolveLines({ settings: { lines: [{ name: 'Đồ Ngủ' }] }, products: [] });
  const b = resolveLines({ settings: { lines: [{ name: 'Đồ Ngủ' }, { name: 'Nội Y' }] }, products: [] });
  assert.deepEqual(names(a), ['Đồ Ngủ']);
  assert.deepEqual(names(b), ['Đồ Ngủ', 'Nội Y']);
});

// ---- the page copy must behave exactly like the shared module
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
const page = vm.runInNewContext(`(() => {
  const DEFAULT_LINES = ${JSON.stringify(DEFAULT_LINES)};
  const UNSORTED = ${JSON.stringify(UNSORTED)};
  const MAX_LINES = 30, MAX_LINE_NAME = 120;
  ${extractFn('tidyLine')}
  ${extractFn('cleanLines')}
  ${extractFn('resolveLines')}
  ${extractFn('renameLine')}
  ${extractFn('visibleLineNames')}
  return { cleanLines, resolveLines, renameLine, visibleLineNames };
})()`);
const plain = (v) => JSON.parse(JSON.stringify(v));

test('page helpers give the same answers as the shared module on the same inputs', () => {
  const states = [
    null, { settings: {}, products: [] },
    { settings: { lines: [{ name: 'Đồ Ngủ', hidden: true }, { name: 'Nội Y' }] }, products: [{ line: 'Váy' }, { line: UNSORTED }, { line: 'nội y' }] },
    { settings: { lines: 'bad' }, products: [{ line: 'Váy' }] },
    { settings: { lines: [{ name: ' a ' }, { name: 'A' }, { name: '' }, null, { name: UNSORTED }] }, products: [] },
  ];
  for (const s of states) {
    assert.deepEqual(plain(page.resolveLines(s)), resolveLines(s), JSON.stringify(s));
  }
  const inputs = [[{ name: 'A' }], [{ name: ' ' }], [{ name: 'A' }, { name: 'a' }], 'x', [{ name: 'Chưa phân loại' }], [{ name: 'x'.repeat(121) }], [{ name: 'Đồ  Ngủ', hidden: 1 }]];
  for (const i of inputs) assert.deepEqual(plain(page.cleanLines(i)), cleanLines(i), JSON.stringify(i));
  const st = { settings: { lines: [{ name: 'A', hidden: false }, { name: 'B', hidden: true }] }, products: [{ line: 'A' }, { line: 'B' }] };
  for (const [from, to] of [['A', 'C'], ['A', 'b'], ['A', 'a'], ['Z', 'Q'], ['A', '']]) {
    assert.deepEqual(plain(page.renameLine(st, from, to)), renameLine(st, from, to), from + '->' + to);
  }
  assert.deepEqual(plain(page.visibleLineNames(resolveLines(states[2]))), visibleLineNames(resolveLines(states[2])));
});

// ---- the page no longer hard-codes the three names
test('the page has no hard-coded line list in the form, the chips or the fallback', () => {
  const { document } = parseHTML(html);
  const select = document.getElementById('prod-line');
  assert.ok(select, 'prod-line exists');
  assert.equal(select.querySelectorAll('option').length, 0, 'options are built from state.settings.lines');
  assert.doesNotMatch(extractFn('renderVault'), /'Tuyến Đi Làm'|'Tuyến Cafe Cuối Tuần'|'Tuyến Tối Giản'/);
  assert.doesNotMatch(html, /p\.line = 'Tuyến Tối Giản'/);
  assert.ok(document.getElementById('line-manager'), 'settings has a line manager');
});

test('a line name with quotes or tags cannot break out of an attribute or inject markup', () => {
  const body = extractFn('renderVault') + extractFn('renderLineManager');
  assert.doesNotMatch(body, /setVaultFilter\('\$\{line\}'\)/);
  assert.doesNotMatch(body, /onclick="[^"]*\$\{(line|l\.name)\}/);
});

// studio-api cannot run under Node (Deno.serve), so this only guards the wiring by reading its source.
test('studio-api validates settings.lines on save and builds the AI prompt from the shop\'s own lines', () => {
  const api = readFileSync(new URL('../supabase/functions/studio-api/index.ts', import.meta.url), 'utf8');
  assert.match(api, /snapshot\.settings\.lines !== undefined[\s\S]{0,200}cleanLines\(snapshot\.settings\.lines\)/);
  assert.match(api, /select\("state"\)\.eq\("id", workspace\)/);
  assert.match(api, /analyzeSystem\(offered\)/);
  assert.match(api, /cleanAnalysis\(parseModelJson\(output, "object"\), \[\.\.\.offered, "Chưa phân loại"\]\)/);
  assert.doesNotMatch(api, /ANALYZE_SYSTEM/);
});

// Drives the real page functions against the real markup (linkedom) with the rest of the page stubbed out.
test('the form, the manager and rename work on the real markup, and hostile names stay inert text', () => {
  const { document } = parseHTML(html);
  const hostile = '"><img src=x onerror=alert(1)> \'q\'';
  const state = { settings: { lines: [{ name: hostile, hidden: false }, { name: 'Ẩn', hidden: true }, { name: 'Đồ Ngủ', hidden: false }] },
    products: [{ id: 'a', line: 'Đồ Ngủ' }, { id: 'b', line: UNSORTED }] };
  const toasts = [];
  let saves = 0;
  const win = { addLineFromForm: null, renameLineAt: null, toggleLineHidden: null };
  const ctx = vm.createContext({
    document, window: win, state, cloud: null, cloudRole: null, activeVaultLine: 'Tất cả',
    saveState: () => { saves++; }, renderVault: () => {}, showToast: (m, kind) => toasts.push([m, kind]),
    escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  });
  const grab = (n) => html.match(new RegExp(`window\\.${n} = function[\\s\\S]*?\\n      };`))[0];
  vm.runInContext([
    `const UNSORTED=${JSON.stringify(UNSORTED)},DEFAULT_LINES=${JSON.stringify(DEFAULT_LINES)},MAX_LINES=30,MAX_LINE_NAME=120;`,
    extractFn('tidyLine'), extractFn('cleanLines'), extractFn('resolveLines'), extractFn('renameLine'), extractFn('visibleLineNames'),
    extractFn('fillLineSelect'), extractFn('canEditLines'), extractFn('commitLines'), extractFn('renderLineManager'),
    grab('addLineFromForm'), grab('renameLineAt'), grab('toggleLineHidden'),
  ].join('\n'), ctx);

  vm.runInContext('fillLineSelect()', ctx);
  const options = [...document.querySelectorAll('#prod-line option')].map((o) => [o.value, o.textContent]);
  assert.deepEqual(options.map((o) => o[0]), [UNSORTED, hostile, 'Đồ Ngủ'], 'hidden line is not offered');
  assert.equal(document.querySelector('#prod-line img'), null);

  vm.runInContext('renderLineManager()', ctx);
  assert.equal(document.querySelectorAll('#line-manager-list input').length, 3);
  assert.equal(document.querySelector('#line-manager-list img'), null, 'no markup injected');
  assert.equal(document.querySelector('#line-manager-list input').getAttribute('value'), hostile);

  win.renameLineAt(2, 'Nội Y');
  assert.deepEqual(plain(state.settings.lines.map((l) => l.name)), [hostile, 'Ẩn', 'Nội Y']);
  assert.equal(state.products[0].line, 'Nội Y');
  assert.equal(saves, 1);
  win.renameLineAt(2, 'ẩn');
  assert.equal(state.settings.lines[2].name, 'Nội Y', 'duplicate rename refused');
  assert.equal(toasts.at(-1)[1], 'error');
  win.toggleLineHidden(1);
  assert.equal(state.settings.lines[1].hidden, false);

  document.getElementById('line-add-input').value = '  Váy  ';
  win.addLineFromForm({ preventDefault() {} });
  assert.equal(state.settings.lines.at(-1).name, 'Váy');
  assert.equal(document.getElementById('line-add-input').value, '');
  document.getElementById('line-add-input').value = 'chưa phân loại';
  win.addLineFromForm({ preventDefault() {} });
  assert.equal(state.settings.lines.length, 4, 'reserved name refused');
});
