// GĐ3: which shop a Studio tab opens, the shop-name rules, and who may create a shop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import { pickWorkspace, cleanShopName, canCreateShop, SHOP_LIMIT, MAX_SHOP_NAME } from "../supabase/functions/_shared/studio_shops.mjs";

const A = "11111111-0000-0000-0000-0000000000a1";
const B = "22222222-0000-0000-0000-0000000000b2";
const C = "33333333-0000-0000-0000-0000000000c3";
const CONFIGURED = "f59a35e3-2280-4a29-91cd-1fbbf530f545";

test("constants match the migration", () => {
  assert.equal(SHOP_LIMIT, 10);
  assert.equal(MAX_SHOP_NAME, 120);
});

test("pickWorkspace: the stored shop wins while the person is still a member", () => {
  const list = [{ workspace_id: A, role: "owner" }, { workspace_id: B, role: "viewer" }];
  assert.equal(pickWorkspace(list, B, A), B);
});

test("pickWorkspace: a stored shop the person left is ignored, the configured shop is used", () => {
  const list = [{ workspace_id: A, role: "owner" }, { workspace_id: CONFIGURED, role: "editor" }];
  assert.equal(pickWorkspace(list, C, CONFIGURED), CONFIGURED);
});

test("pickWorkspace: a person who belongs only to shop B opens B, never shop A", () => {
  const list = [{ workspace_id: B, role: "viewer" }];
  assert.equal(pickWorkspace(list, null, A), B);
  assert.equal(pickWorkspace(list, A, A), B);
});

test("pickWorkspace: with no stored value, the configured shop is used when it is in the list", () => {
  const list = [{ workspace_id: A, role: "owner" }, { workspace_id: CONFIGURED, role: "owner" }];
  assert.equal(pickWorkspace(list, null, CONFIGURED), CONFIGURED);
});

test("pickWorkspace: an empty list falls back to the configured shop (join-request target)", () => {
  assert.equal(pickWorkspace([], A, CONFIGURED), CONFIGURED);
  assert.equal(pickWorkspace(null, null, CONFIGURED), CONFIGURED);
});

test("pickWorkspace: rows without a string workspace_id are ignored", () => {
  const list = [{ workspace_id: null, role: "owner" }, { role: "owner" }, { workspace_id: B, role: "viewer" }];
  assert.equal(pickWorkspace(list, null, A), B);
});

test("cleanShopName: trims and collapses whitespace", () => {
  assert.deepEqual(cleanShopName("   Shop    Mới  "), { ok: true, name: "Shop Mới" });
});

test("cleanShopName: blank or non-string is rejected", () => {
  assert.equal(cleanShopName("   ").ok, false);
  assert.equal(cleanShopName("   ").message, "Nhập tên shop.");
  assert.equal(cleanShopName(undefined).ok, false);
});

test("cleanShopName: 120 characters accepted, 121 rejected", () => {
  assert.equal(cleanShopName("x".repeat(120)).ok, true);
  const long = cleanShopName("x".repeat(121));
  assert.equal(long.ok, false);
  assert.equal(long.message, "Tên shop dài tối đa 120 ký tự.");
});

test("canCreateShop: only a person who owns at least one shop", () => {
  assert.equal(canCreateShop([{ workspace_id: A, role: "owner" }]), true);
  assert.equal(canCreateShop([{ workspace_id: B, role: "editor" }, { workspace_id: C, role: "viewer" }]), false);
  assert.equal(canCreateShop([]), false);
  assert.equal(canCreateShop(null), false);
});

// ---- the copy inlined in studio-staging/index.html must give the same answers as the shared module
const html = readFileSync(new URL("../studio-staging/index.html", import.meta.url), "utf8");
function extractFn(name) {
  const m = new RegExp(`function ${name}\\(`).exec(html);
  assert.ok(m, `function ${name} not found in studio-staging/index.html`);
  let depth = 0;
  for (let j = html.indexOf("{", m.index); j < html.length; j++) {
    if (html[j] === "{") depth++;
    else if (html[j] === "}" && --depth === 0) return html.slice(m.index, j + 1);
  }
  throw new Error("unbalanced braces in " + name);
}
const constant = (name) => Number(new RegExp(`const ${name} = (\\d+);`).exec(html)?.[1]);
const page = vm.runInNewContext(`(() => {
  const SHOP_LIMIT = ${constant("SHOP_LIMIT")}, MAX_SHOP_NAME = ${constant("MAX_SHOP_NAME")};
  ${extractFn("pickWorkspace")}
  ${extractFn("cleanShopName")}
  ${extractFn("canCreateShop")}
  return { pickWorkspace, cleanShopName, canCreateShop, SHOP_LIMIT, MAX_SHOP_NAME };
})()`);
const plain = (v) => JSON.parse(JSON.stringify(v));

test("page constants equal the shared constants", () => {
  assert.equal(page.SHOP_LIMIT, SHOP_LIMIT);
  assert.equal(page.MAX_SHOP_NAME, MAX_SHOP_NAME);
});

test("page pickWorkspace gives the same answer as the shared module on the same inputs", () => {
  const lists = [
    [], null, undefined, "x",
    [{ workspace_id: A, role: "owner" }],
    [{ workspace_id: A, role: "owner" }, { workspace_id: B, role: "viewer" }],
    [{ workspace_id: B, role: "viewer" }, { workspace_id: CONFIGURED, role: "editor" }],
    [{ workspace_id: null }, { role: "owner" }, null, { workspace_id: C, role: "viewer" }],
  ];
  for (const list of lists) {
    for (const stored of [null, undefined, "", A, B, C, CONFIGURED, 42]) {
      for (const configured of [CONFIGURED, A, undefined]) {
        assert.equal(page.pickWorkspace(list, stored, configured), pickWorkspace(list, stored, configured),
          JSON.stringify({ list, stored, configured }));
      }
    }
  }
});

test("page cleanShopName gives the same answer as the shared module on the same inputs", () => {
  const inputs = ["", "   ", "  a  b ", "Shop\t\nMới", "x".repeat(120), "x".repeat(121), " " + "x".repeat(120) + " ",
    "\"><img src=x onerror=alert(1)> 'q'", undefined, null, 5, {}];
  for (const input of inputs) assert.deepEqual(plain(page.cleanShopName(input)), cleanShopName(input), JSON.stringify(input));
});

test("page canCreateShop gives the same answer as the shared module on the same inputs", () => {
  const lists = [[], null, undefined, "x", [null], [{ role: "owner" }], [{ role: "editor" }, { role: "viewer" }],
    [{ role: "viewer" }, { role: "owner" }]];
  for (const list of lists) assert.equal(page.canCreateShop(list), canCreateShop(list), JSON.stringify(list));
});

// ---- migration, rollback and the DB test script
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = "../supabase/migrations/20261218000100_studio_multi_shop.sql";
const ROLLBACK = "../docs/superpowers/plans/2026-12-18-studio-multi-shop-rollback.sql";

test("the rollback file named in the migration header exists and drops exactly the two functions", () => {
  const migration = read(MIGRATION);
  assert.ok(migration.includes("docs/superpowers/plans/2026-12-18-studio-multi-shop-rollback.sql"));
  assert.ok(existsSync(new URL(ROLLBACK, import.meta.url)), "rollback file missing");
  const rollback = read(ROLLBACK);
  assert.match(rollback, /drop function if exists public\.create_my_shop\(text\);/);
  assert.match(rollback, /drop function if exists public\.my_studio_workspaces\(\);/);
  assert.match(rollback, /begin;[\s\S]*commit;/);
  assert.match(rollback, /already created with create_my_shop are KEPT/i, "says that created shops stay");
  assert.doesNotMatch(rollback.replace(/--.*$/gm, ""), /drop table|delete from|truncate|alter table/i, "no data is touched");
  assert.ok(!rollback.includes("\u2014"), "no em dash");
});

test("scripts/test-db.sh rolls the multi-shop migration back, reloads it and re-runs its test", () => {
  const script = read("../scripts/test-db.sh");
  assert.ok(script.includes("2026-12-18-studio-multi-shop-rollback.sql"));
  assert.ok(script.includes("20261218000100_studio_multi_shop.sql"));
  const at = (needle, from = 0) => { const i = script.indexOf(needle, from); assert.ok(i >= 0, needle + " not in test-db.sh"); return i; };
  const allTests = at("supabase/tests/*.test.sql");
  const rollback = at("load \"$MULTI_ROLLBACK\"", allTests);
  const reload = at("load \"$MULTI_MIGRATION\"", rollback);
  const retest = at("load \"$MULTI_TEST\"", reload);
  assert.ok(retest > reload && reload > rollback && rollback > allTests);
  assert.ok(script.includes("96_studio_multi_shop.test.sql"));
});

test("the SQL test covers the exact limit, the ordering, the fresh state and the forbidden callers", () => {
  const sql = read("../supabase/tests/96_studio_multi_shop.test.sql");
  assert.match(sql, /owned <> 10/, "checks exactly 10 owned shops before the refused call");
  assert.match(sql, /SHOP_LIMIT/);
  assert.match(sql, /revision <> 0/);
  assert.match(sql, /state \? 'products' and w\.state \? 'drafts' and w\.state \? 'settings'/);
  assert.match(sql, /assert_list_order/);
  assert.match(sql, /'editor@shop3\.test'/, "an editor-only caller");
  assert.match(sql, /'nobody@nowhere\.test'/, "a caller who is a member of nothing");
});
