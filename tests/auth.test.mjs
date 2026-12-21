import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseShop,
  cleanCode,
  authOptions,
  checkPassword,
} from "../shared/auth.mjs";
const shops = [
  { workspace_id: "A", role: "owner" },
  { workspace_id: "B", role: "editor" },
];
test("choose a permitted shop or ask rather than using stale access", () => {
  assert.equal(chooseShop(shops, "B").role, "editor");
  assert.equal(chooseShop(shops, "gone"), null);
  assert.equal(chooseShop([shops[1]], null).workspace_id, "B");
  assert.equal(chooseShop([], null), null);
});
test("invite codes are normalized without accepting partial codes", () => {
  assert.equal(
    cleanCode(" abcd-ef01-2345-6789-abcd-ef01-2345-6789 "),
    "abcdef0123456789abcdef0123456789",
  );
  assert.throws(() => cleanCode("short"));
});
test("temporary sign-in isolates session storage and broadcast key", () => {
  const storage = { getItem: () => "tab" };
  assert.equal(authOptions(storage).auth.storage, storage);
  assert.equal(authOptions(storage).auth.storageKey, "codi-tab-auth");
  assert.equal(authOptions({ getItem: () => null }).auth.storageKey, undefined);
});
test("new passwords reject short or mismatching confirmations", () => {
  assert.throws(() => checkPassword("abc", "abc"));
  assert.throws(() => checkPassword("correct-length", "different"));
  assert.doesNotThrow(() => checkPassword("correct-length", "correct-length"));
});

test("after acceptance do not fall back to another shop", () => {
  assert.equal(chooseShop([shops[0]], "B", true), null);
});
