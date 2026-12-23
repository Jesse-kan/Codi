// Role gate for studio-api (pure, no Deno): kept as .mjs so `npm test` imports the code the Edge Function runs.
// Roles come from studio_members.role: owner = Quản trị, editor = Biên tập, viewer = Chỉ xem.

// Actions that change data or spend Claude credit. Viewers may only `read`.
export const WRITE_ACTIONS = [
  "save", "approve_post", "edit_post", "reschedule_post", "cancel_post", "mark_published",
  "generate_plan", "rewrite_caption", "analyze_image",
];

// Only owner (Quản trị) and editor (Biên tập) write. Anything else, including an unknown role, is read-only.
export function canWrite(role) {
  return role === "owner" || role === "editor";
}

// Returns the Vietnamese refusal for a role that may not run `action`, or null when allowed.
export function writeRefusal(role, action) {
  if (action === "read") return null;
  if (canWrite(role)) return null;
  return "Tài khoản này chỉ xem, chưa được sửa hoặc dùng AI. Nhờ chủ shop nâng quyền Biên tập.";
}
