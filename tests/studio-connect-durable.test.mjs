import test from "node:test";
import assert from "node:assert/strict";
import {
  authorize,
  durable,
  granted,
  needsRefresh,
  refresh,
  Unverified,
} from "../supabase/functions/_shared/studio_connect.mjs";
const settings = { id: "12345", secret: "sample-only", config: "54321" };
const calls = [];
const api = (...results) => async (url, options) => {
  assert.equal(options.redirect, "error");
  calls.push({ url: String(url), options });
  return Response.json(results.shift());
};
test("FB swaps to a long-lived user token, secret stays in the POST body", async () => {
  calls.length = 0;
  const out = await durable(
    "FB",
    settings,
    { access_token: "short", expires_in: 3600 },
    api({ access_token: "long", expires_in: 5183944 }),
  );
  assert.deepEqual(out, { token: "long", expires_in: null });
  assert.doesNotMatch(calls[0].url, /sample-only|short/);
  assert.equal(calls[0].options.method, "POST");
  const body = calls[0].options.body;
  assert.equal(body.get("grant_type"), "fb_exchange_token");
  assert.equal(body.get("fb_exchange_token"), "short");
});
test("IG system-user token is kept as non-expiring without a call", async () => {
  const out = await durable("IG", settings, { access_token: "suat", expires_in: 0 }, () => {
    throw new Error("no call expected");
  });
  assert.deepEqual(out, { token: "suat", expires_in: null });
});
test("Threads swaps to a 60-day token", async () => {
  calls.length = 0;
  const out = await durable(
    "Threads",
    settings,
    { access_token: "short" },
    api({ access_token: "long", token_type: "bearer", expires_in: 5184000 }),
  );
  assert.deepEqual(out, { token: "long", expires_in: 5184000 });
  const u = new URL(calls[0].url);
  assert.equal(u.hostname, "graph.threads.net");
  assert.equal(u.searchParams.get("grant_type"), "th_exchange_token");
});
test("a refused swap never falls back to the short token", async () => {
  for (const reply of [{ error: { message: "x" } }, {}, { access_token: "" }]) {
    await assert.rejects(
      durable("Threads", settings, { access_token: "short" }, api(reply)),
      Unverified,
    );
    await assert.rejects(
      durable("FB", settings, { access_token: "short" }, api(reply)),
      Unverified,
    );
  }
});
test("only Threads close to expiry is refreshed", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  const at = (days) => new Date(now + days * 86400000).toISOString();
  assert.equal(needsRefresh("Threads", at(5), now), true);
  assert.equal(needsRefresh("Threads", at(30), now), false);
  assert.equal(needsRefresh("Threads", at(-1), now), false);
  assert.equal(needsRefresh("FB", at(5), now), false);
  assert.equal(needsRefresh("Threads", null, now), false);
});
test("refresh returns the new lifetime", async () => {
  const out = await refresh("long", api({ access_token: "newer", expires_in: 5184000 }));
  assert.deepEqual(out, { token: "newer", expires_in: 5184000 });
  await assert.rejects(refresh("long", api({ error: {} })), Unverified);
});
test("granted returns the real permissions, or null when Meta does not say", async () => {
  const url = authorize("Threads", settings, "s");
  assert.match(url, /scope=threads_basic%2Cthreads_content_publish/);
  assert.deepEqual(await granted("FB", settings, "t", api({ data: { is_valid: true, scopes: ["pages_manage_posts", 5] } })), ["pages_manage_posts"]);
  assert.equal(await granted("FB", settings, "t", api({ data: { is_valid: false, scopes: ["x"] } })), null);
  assert.equal(await granted("FB", settings, "t", async () => { throw new Error("down"); }), null);
});
