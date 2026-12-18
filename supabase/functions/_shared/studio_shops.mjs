// Which shop a Studio tab opens, and what a new shop may be called. Pure helpers: no Deno, no network, so
// `npm test` imports the same code. studio-staging/index.html carries a copy of these functions (the page is one
// file with no module loader); tests/studio-shops.test.mjs runs both copies on the same inputs and keeps them in step.
//
// The shop list comes from public.my_studio_workspaces() (migration 20261218000100): only shops the signed-in
// person is a member of, with their role. An empty list means "not a member of any shop yet": the page then
// keeps using the configured shop, which is where the join request goes (request_studio_access).

export const SHOP_LIMIT = 10; // shops one person may own; mirrored by create_my_shop() in the migration
export const MAX_SHOP_NAME = 120;

// Rules, in order:
//  1. the shop saved in the browser (codi_active_workspace, shared with Orders) if the person is still a member of it;
//  2. otherwise the configured shop if the person is a member of it;
//  3. otherwise the first shop in the list (a person who belongs only to shop B opens B, never shop A);
//  4. with an empty list, the configured shop (the join-request target).
export function pickWorkspace(list, stored, configured) {
  const shops = Array.isArray(list) ? list.filter((shop) => shop && typeof shop.workspace_id === "string") : [];
  const ids = shops.map((shop) => shop.workspace_id);
  if (!ids.length) return configured;
  if (typeof stored === "string" && ids.includes(stored)) return stored;
  if (typeof configured === "string" && ids.includes(configured)) return configured;
  return ids[0];
}

// The shop name the owner typed: whitespace trimmed and collapsed, 1 to 120 characters.
export function cleanShopName(value) {
  if (typeof value !== "string") return { ok: false, message: "Nhập tên shop." };
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, message: "Nhập tên shop." };
  if (name.length > MAX_SHOP_NAME) return { ok: false, message: "Tên shop dài tối đa " + MAX_SHOP_NAME + " ký tự." };
  return { ok: true, name };
}

// Only a person who owns at least one shop may create another one (create_my_shop enforces the same rule).
export function canCreateShop(list) {
  return Array.isArray(list) && list.some((shop) => shop && shop.role === "owner");
}
