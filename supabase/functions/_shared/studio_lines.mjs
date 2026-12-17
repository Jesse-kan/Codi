// "Tuyến đồ" (product lines) of ONE Studio shop. Pure helpers: no Deno, no network, so `npm test` can import the
// very same code the Edge Function runs. studio-staging/index.html carries a copy of the functions below
// (the page is a single file with no module loader); tests/studio-lines.test.mjs keeps the two in step.
//
// Where the list lives: studio_workspaces.state.settings.lines = [{ name, hidden }]. "Chưa phân loại" is not in the
// list: it always exists and cannot be added, renamed or hidden. A product keeps the line NAME in product.line.
// Draft.line is a free label written by the AI, it is not a tuyến đồ and is never touched here.

export const UNSORTED = "Chưa phân loại";
export const DEFAULT_LINES = ["Tuyến Đi Làm", "Tuyến Cafe Cuối Tuần", "Tuyến Tối Giản"];
export const MAX_LINES = 30;
export const MAX_LINE_NAME = 120;

function tidyLine(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// Validates a list the browser wants to save. Returns { ok, lines } or { ok: false, message }.
export function cleanLines(value) {
  if (!Array.isArray(value)) return { ok: false, message: "Danh sách tuyến đồ không hợp lệ." };
  if (value.length > MAX_LINES) return { ok: false, message: "Tối đa " + MAX_LINES + " tuyến đồ." };
  const seen = new Set();
  const lines = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return { ok: false, message: "Danh sách tuyến đồ không hợp lệ." };
    const name = tidyLine(item.name);
    if (!name) return { ok: false, message: "Tên tuyến đồ không được để trống." };
    if (name.length > MAX_LINE_NAME) return { ok: false, message: "Tên tuyến đồ dài tối đa " + MAX_LINE_NAME + " ký tự." };
    const key = name.toLowerCase();
    if (key === UNSORTED.toLowerCase()) return { ok: false, message: "\"" + UNSORTED + "\" là mục có sẵn, không thêm hay đổi tên." };
    if (seen.has(key)) return { ok: false, message: "Tên tuyến \"" + name + "\" bị trùng." };
    seen.add(key);
    lines.push({ name, hidden: Boolean(item.hidden) });
  }
  return { ok: true, lines };
}

// The lines a shop really has: the saved list (or the three old lines when none was saved), plus every line name
// that a product already uses, so no product loses its label. Never throws, never mutates.
export function resolveLines(state) {
  const settings = state && typeof state === "object" ? state.settings : null;
  const stored = settings && Array.isArray(settings.lines) ? settings.lines : null;
  const seen = new Set();
  const lines = [];
  const add = (value, hidden) => {
    const name = tidyLine(value);
    const key = name.toLowerCase();
    if (!name || name.length > MAX_LINE_NAME || key === UNSORTED.toLowerCase() || seen.has(key)) return;
    seen.add(key);
    lines.push({ name, hidden });
  };
  if (stored) {
    for (const item of stored) if (item && typeof item === "object") add(item.name, Boolean(item.hidden));
  } else {
    for (const name of DEFAULT_LINES) add(name, false);
  }
  const products = state && Array.isArray(state.products) ? state.products : [];
  for (const product of products) if (product && typeof product === "object") add(product.line, false);
  return lines;
}

// Renames one line and the products on it. Returns { ok, lines, products } without touching the input.
// Posts already scheduled (studio_posts.line) and drafts keep their old text: they are history, not a tuyến.
export function renameLine(state, from, to) {
  const current = resolveLines(state);
  const index = current.findIndex((line) => line.name === from);
  if (index < 0) return { ok: false, message: "Không tìm thấy tuyến này." };
  const check = cleanLines(current.map((line, i) => (i === index ? { name: to, hidden: line.hidden } : line)));
  if (!check.ok) return check;
  const name = check.lines[index].name;
  const products = (state && Array.isArray(state.products) ? state.products : [])
    .map((product) => (product && product.line === from ? { ...product, line: name } : product));
  return { ok: true, lines: check.lines, products };
}

// Names the AI may pick from and the form may offer (hidden lines excluded).
export function visibleLineNames(lines) {
  return lines.filter((line) => !line.hidden).map((line) => line.name);
}
