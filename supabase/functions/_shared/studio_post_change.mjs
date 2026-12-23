// What each action on an approved post may change, and which statuses refuse it (pure, imported by studio-api and tests).
// A Published post is final. A Cancelled post comes back only by being given a new time.
export const POST_CHANGES = ["edit_post", "reschedule_post", "cancel_post", "mark_published"];

// Sheets shows the raw text for a status it does not know, so the installed Apps Script needs no update for this one.
export const sheetStatus = (status) => status === "Cancelled" ? "Đã hủy" : status;

// `caption` and `scheduledAt` are already validated. edit_post without a time keeps the current time and status.
export function postChange(action, { caption, scheduledAt } = {}) {
  const timed = scheduledAt ? { scheduled_at: scheduledAt, status: "Scheduled" } : {};
  if (action === "edit_post") return { patch: { caption, ...timed }, refuse: scheduledAt ? ["Published"] : ["Published", "Cancelled"] };
  if (action === "reschedule_post" && scheduledAt) return { patch: timed, refuse: ["Published"] };
  if (action === "cancel_post") return { patch: { status: "Cancelled" }, refuse: ["Published", "Cancelled"] };
  if (action === "mark_published") return { patch: { status: "Published" }, refuse: ["Published", "Cancelled"] };
  throw new Error("Unknown post change");
}
