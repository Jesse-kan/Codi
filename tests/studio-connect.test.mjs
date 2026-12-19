import test from "node:test";
import assert from "node:assert/strict";
import {
  account,
  authorize,
  exchange,
  identify,
  open,
  seal,
  Unverified,
} from "../supabase/functions/_shared/studio_connect.mjs";
const settings = { id: "12345", secret: "sample-only", config: "54321" };
const api = (...results) => async (url, options) => {
  assert.equal(options.redirect, "error");
  assert.doesNotMatch(String(url), /sample-only|private-key|sample-code/);
  return Response.json(results.shift());
};
test("exact target is mandatory", () => {
  assert.equal(account("IG", "@My.Shop"), "my.shop");
  for (
    const [p, v] of [["FB", "name"], ["FB", "10?fields"], ["IG", "../a/b"], [
      "X",
      "me",
    ], ["Threads", ""]]
  ) {
    assert.throws(() => account(p, v), Unverified);
  }
});
for (
  const [channel, host] of [["FB", "www.facebook.com"], [
    "IG",
    "www.facebook.com",
  ], ["Threads", "www.threads.com"]]
) {
  test(
    channel + " uses a fixed redirect and exchanges only server-side",
    async () => {
      const u = new URL(authorize(channel, settings, "example"));
      assert.equal(u.hostname, host);
      assert.equal(u.searchParams.get("state"), "example");
      assert.equal(u.searchParams.get("response_type"), "code");
      assert.ok(!u.href.includes(settings.secret));
      if (channel !== "Threads") {
        assert.equal(u.searchParams.get("config_id"), settings.config);
      }
      const mock = async (url, options) => {
        assert.equal(options.method, "POST");
        assert.equal(
          options.body.get("redirect_uri"),
          u.searchParams.get("redirect_uri"),
        );
        assert.equal(options.body.get("code"), "sample-code");
        return api({ access_token: "private-key" })(url, options);
      };
      assert.equal(
        (await exchange(channel, settings, "sample-code", mock)).access_token,
        "private-key",
      );
    },
  );
}
test("FB resolves by Page ID without listing other Pages and checks Page token identity", async () => {
  const p = await identify(
    "FB",
    "12345",
    "private-key",
    api({ id: "12345", access_token: "test-page" }, {
      id: "12345",
      name: "Shop",
    }),
  );
  assert.deepEqual(p, { id: "12345", name: "Shop", token: "test-page" });
  for (
    const obj of [{ id: "12345", name: "Shop" }, {
      id: "56789",
      access_token: "page",
    }, { error: { message: "sample-only" } }]
  ) {
    await assert.rejects(
      identify("FB", "12345", "private-key", api(obj)),
      Unverified,
    );
  }
  await assert.rejects(
    identify(
      "FB",
      "12345",
      "private-key",
      api({ id: "12345", access_token: "page" }, {
        id: "99999",
        name: "Other",
      }),
    ),
    Unverified,
  );
});
for (const p of ["IG", "Threads"]) {
  test(p + " rejects account mixups", async () => {
    const shop = { id: "12345", username: "Shop" };
    const response = p === "IG"
      ? { data: [{ id: "11222", username: "Another" }, shop] }
      : shop;
    assert.equal(
      (await identify(p, "shop", "private-key", api(response))).name,
      "@Shop",
    );
    await assert.rejects(
      identify(p, "other", "private-key", api(response)),
      Unverified,
    );
  });
}
test("stored token cannot be moved between accounts, shops or channels", async () => {
  const key = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  );
  const box = await seal(key, "a:IG:1", "private-key");
  assert.ok(!box.includes("private-key"));
  assert.equal(await open(key, "a:IG:1", box), "private-key");
  for (const target of ["b:IG:1", "a:FB:1", "a:IG:2"]) {
    await assert.rejects(open(key, target, box));
  }
});

test("failed login preserves verified accounts and retry controls", async () => {
  const els = {};
  const element = () => ({
    children: [],
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren() {
      this.children = [];
    },
  });
  const doc = {
    getElementById(id) {
      return els[id] ??= element();
    },
    createElement: element,
  };
  doc.getElementById("connect-channel").value = "FB";
  const storage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () =>
        JSON.stringify({
          ws: "w",
          until: Date.now() + 10000,
          state: "mock",
          code: "example",
        }),
      removeItem() {},
    },
  });
  try {
    const { connections } = await import(
      "../studio-staging/connect-ui.mjs?retry"
    );
    const calls = [];
    await connections(doc, async (action, _, ws) => {
      calls.push([action, ws]);
      if (action === "finish") throw Error("Sai tài khoản");
      return {
        items: [{ channel: "FB", account_id: "1111", name: "Other" }],
        enabled: ["FB"],
      };
    }, () => true)("w");
    assert.deepEqual(calls, [["finish", "w"], ["list", "w"]]);
    assert.equal(els["connect-message"].textContent, "Sai tài khoản");
    assert.equal(els["connect-submit"].disabled, false);
    assert.equal(els["connect-list"].children.length, 1);
  } finally {
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: storage,
    });
  }
});

test("Unified Login follows cursors only on Graph and ignores paging URLs", async () => {
  let count = 0;
  const profile = await identify(
    "IG",
    "target",
    "private-key",
    async (url, options) => {
      assert.equal(new URL(url).hostname, "graph.facebook.com");
      assert.match(url, /assigned_instagram_accounts/);
      if (!count++) {
        return api({
          data: [],
          paging: {
            next: "https://invalid.example",
            cursors: { after: "cursor" },
          },
        })(url, options);
      }
      assert.equal(new URL(url).searchParams.get("after"), "cursor");
      return api({ data: [{ id: "12345", username: "Target" }] })(url, options);
    },
  );
  assert.equal(profile.id, "12345");
});
