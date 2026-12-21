const $ = (id) => document.getElementById(id),
  app = $("app");
const paths = {
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  eye: '<path d="M2 12Q12-4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  hide: '<path d="m3 3 18 18M9 5.5Q16 4 22 12l-3 4M5 7 2 12q7 11 15 5"/>',
  back: '<path d="M20 12H4m7 7-7-7 7-7"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/>',
  key: '<circle cx="8" cy="15" r="5"/><path d="m12 12 9-9m-3 3 3 3m-7 1 2 2"/>',
  shop: '<path d="M4 12v8h16v-8M3 9l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0Zm7 11v-5h4v5"/>',
  done: '<path d="m4 12 5 5L20 6"/>',
};
function ic(k) {
  return (
    '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true">' +
    paths[k] +
    "</svg>"
  );
}
const google =
  '<svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76c-.98.66-2.23 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"/><path fill="#FBBC05" d="M5.84 14.1a6.57 6.57 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88z"/><path fill="#EA4335" d="M12 5.37c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.57 10.57 0 0 0 12 1a11 11 0 0 0-9.82 6.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37Z"/></svg>';
const btn = (a, t, c = "") =>
  '<button type="button" data-do="' +
  a +
  '" class="' +
  c +
  '">' +
  t +
  "</button>";
const row = (a, i, t, d) =>
  btn(
    a,
    '<span class="avatar">' +
      (paths[i] ? ic(i) : i) +
      "</span><span>" +
      t +
      "<small>" +
      d +
      "</small></span>" +
      ic("right"),
    "row",
  );
const intro = (h, p = "") =>
  '<div class="intro"><h1 tabindex="-1">' +
  h +
  "</h1>" +
  (p ? "<p>" + p + "</p>" : "") +
  "</div>";
const note = (t) => '<div class="notice">' + t + "</div>",
  sym = (i) => '<div class="symbol">' + ic(i) + "</div>";
const back = (a = "login") => btn(a, ic("back") + "Quay lại", "back");

export { $, app, ic, google, btn, row, intro, note, sym, back };
