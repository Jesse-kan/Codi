// Run from the repo root in its own process (no network permissions needed once dependencies are cached).
// deno run --no-lock --node-modules-dir=auto --allow-env --allow-read scripts/check-studio-social.mjs
// Local smoke test. Only the external Supabase Auth and PostgREST responses are simulated.
import assert from "node:assert/strict";
let handler, role, persisted, scheduled, version = 1;
const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const api = "https://local.test";
Deno.env.set("SUPABASE_URL", api);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "local-fixture");
Deno.serve = (fn) => {
  handler = fn;
};
globalThis.fetch = async (info, init) => {
  const req = new Request(info, init);
  const url = new URL(req.url);
  assert.equal(url.origin, api);
  const entity = url.pathname.split("/").at(-1);
  if (entity === "user") return Response.json({ id: "test-member" });
  if (entity === "studio_members") return Response.json([{ role }]);
  if (entity === "studio_workspaces") {
    const state = url.searchParams.get("id") === "eq." + A ? persisted : null;
    if (url.searchParams.get("select") === "ai_provider") {
      return Response.json([{ ai_provider: "gemini" }]);
    }
    return Response.json({ state, revision: version });
  }
  if (entity === "studio_save_workspace") {
    const { shop, snapshot, expected } = await req.json();
    assert.equal(shop, A);
    if (expected !== version) return Response.json(null);
    persisted = snapshot;
    return Response.json(++version);
  }
  if (entity === "studio_posts") {
    if (req.method === "GET") {
      return Response.json(scheduled ? [scheduled] : []);
    }
    scheduled = await req.json();
    return new Response(null, { status: 201 });
  }
  if (entity === "studio_inbox") return Response.json([]);
  throw Error("Unexpected stub endpoint " + entity);
};
await import("../supabase/functions/studio-api/index.ts");
async function act(action, fields, expected = 200, wsId = A) {
  const resp = await handler(
    new Request(api, {
      method: "POST",
      headers: { authorization: "Bearer local-fixture" },
      body: JSON.stringify({ action, workspace_id: wsId, ...fields }),
    }),
  );
  const result = await resp.json();
  assert.equal(resp.status, expected, JSON.stringify(result));
  return result;
}
const sample = {
  name: "A Shop",
  channel: "FB",
  url: "https://www.facebook.com/shopa",
};
const sample2 = {
  name: "B Shop",
  channel: "FB",
  url: "https://www.facebook.com/shopb",
};
function save(socialLinks) {
  return {
    state: { settings: { socialLinks }, drafts: [], products: [] },
    revision: version,
  };
}
const approve = {
  post_id: "test",
  channels: ["FB"],
  target_urls: [sample.url, sample2.url],
  tuyen_do: "Nam",
  caption: "Test",
  scheduled_time: "2099-01-01 12:10",
};
role = "owner";
await act("save", save([sample, sample2]));
assert.deepEqual(persisted.settings.socialLinks, [sample, sample2]);
console.log("PASS owner saves multiple pages");
role = "editor";
await act("save", save([]), 400);
assert.equal(persisted.settings.socialLinks.length, 2);
console.log("PASS editor cannot remove links");
await act("save", save(undefined));
assert.equal(persisted.settings.socialLinks.length, 2);
console.log("PASS legacy editor save preserves links");
role = "viewer";
await act("save", save([]), 403);
await act("approve_post", approve, 403);
console.log("PASS viewer rejected");
role = "editor";
await act("approve_post", approve, 400, B);
assert.equal(scheduled, undefined);
console.log("PASS no foreign targets");
await act("approve_post", { ...approve, target_urls: [] }, 400);
assert.equal(scheduled, undefined);
console.log("PASS explicit page required");
await act("approve_post", approve);
assert.deepEqual(scheduled.destinations, [sample, sample2]);
console.log("PASS approve with both destinations");
role = "owner";
await act("save", save([sample]));
const read = await act("read", {});
assert.equal(read.social_ready, true);
assert.deepEqual(read.posts[0].destinations, [sample, sample2]);
assert.equal(read.state.settings.socialLinks.length, 1);
console.log("PASS removing link leaves schedule intact");
