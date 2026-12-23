// Which shop a studio-api request may touch (pure, no Deno): kept as .mjs so `npm test` imports the code the
// Edge Function runs. studio-api used to accept ONE shop (env STUDIO_WORKSPACE_ID). Now:
//  - a signed-in member may use any shop they belong to (memberDecision);
//  - the shared Javis key (javis_ingest) stays limited to the one configured shop (ingestScope);
//  - the Sheets/Telegram bridge belongs to the configured shop only, and other shops are told so (syncNote).

export const WORKSPACE_ID_PATTERN = /^[a-f0-9-]{36}$/;

const NOT_A_MEMBER = "Tài khoản chưa được cấp quyền Studio.";

// Every decision has the same four fields (ok, role, status, message), so the TypeScript caller can read any of
// them without narrowing first.

// `membership` is the studio_members row of THIS user in THIS shop (or null). No row means no access.
export function memberDecision(membership) {
  const role = membership && typeof membership === "object" ? membership.role : null;
  if (typeof role !== "string" || !role) return { ok: false, role: "", status: 403, message: NOT_A_MEMBER };
  return { ok: true, role, status: 200, message: "" };
}

// The Javis key is shared, so it only reaches the one shop named in env. If that env is empty nothing matches
// (an empty id must never equal an empty config).
export function ingestScope(workspace, configured) {
  const shop = typeof configured === "string" ? configured.trim() : "";
  if (!shop || typeof workspace !== "string" || workspace !== shop) {
    return { ok: false, status: 403, message: "Workspace ngoài phạm vi." };
  }
  return { ok: true, status: 200, message: "" };
}

// The Google Sheets and Telegram jobs only claim posts of the configured shop (studio_claim). A post saved in
// any other shop is kept, but never synced, and the owner must hear that instead of waiting for nothing.
export function syncNote(workspace, bridgeWorkspace) {
  const bridge = typeof bridgeWorkspace === "string" ? bridgeWorkspace.trim() : "";
  if (bridge && workspace === bridge) {
    return { synced: true, message: "Đã lưu lịch. Google Sheets sẽ cập nhật sau vài giây." };
  }
  return {
    synced: false,
    message: "Đã lưu lịch. Shop này chưa nối Google Sheets và Telegram, nên bài không tự đồng bộ hay nhắn Telegram.",
  };
}
