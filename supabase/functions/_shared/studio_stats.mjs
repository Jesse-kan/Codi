// Likes, comments and shares of one published post (pure: `send` is passed in). Uses only the permissions CODI already has;
// views and reach need extra Meta permissions and are not read. Any failure is null: "unknown" must never look like zero.
const graph = "https://graph.facebook.com/v27.0/";
const fields = {
  FB: "reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count),shares",
  IG: "like_count,comments_count",
};
const count = (n) => Number.isInteger(n) && n >= 0 ? n : null;

export async function readStats({ channel, id, token, send = fetch }) {
  if (!fields[channel] || !/^[0-9_]{1,100}$/.test(String(id))) return null;
  try {
    const response = await send(`${graph}${id}?fields=${fields[channel]}`, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const body = await response.json();
    if (!response.ok || body.error) return null;
    const likes = count(channel === "FB" ? body.reactions?.summary?.total_count : body.like_count);
    const comments = count(channel === "FB" ? body.comments?.summary?.total_count : body.comments_count);
    // Instagram leaves out like_count when the owner hides likes.
    if (likes === null && comments === null) return null;
    return { likes, comments, shares: channel === "FB" ? count(body.shares?.count) ?? 0 : null };
  } catch { return null; }
}
