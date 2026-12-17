// GĐ3: which shop a Studio tab opens, the shop-name rules, and who may create a shop.
import { test } from "node:test";
import assert from "node:assert/strict";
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
