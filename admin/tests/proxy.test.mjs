import test from "node:test";
import assert from "node:assert/strict";
import app from "../worker.ts";
const origin = "https://admin.example";
const env = {
  LOGIN: { limit: async () => ({ success: true }) },
  PANEL_URL: "https://origin.example:8443/hidden/",
};
const call = (path, init = {}, bindings = env) =>
  app.request(origin + "/api/" + path, init, bindings);
const post = {
  method: "POST",
  headers: { origin, "X-VPN": "1", Cookie: "other=value; vpn_session=test" },
  body: "{}",
};
test("rejects cross-origin writes, missing CSRF, unknown routes and encoded separators", async () => {
  for (const headers of [
    { origin },
    { "X-VPN": "1" },
    { origin: "https://foreign.example", "X-VPN": "1" },
  ]) {
    assert.equal((await call("login", { ...post, headers })).status, 403);
  }
  for (const path of [
    "nodes/x%2Fy",
    "nodes/x%252Fy",
    "unknown",
    "state?debug",
    "subs/a/qr",
  ])
    assert.equal((await call(path, post)).status, 404);
  assert.equal((await call("state", {}, {})).status, 502);
});
test("preserves only the panel cookie and never shares the private path", async (t) => {
  const cookie = "vpn_session=new; Path=/; HttpOnly; Secure; SameSite=Strict";
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { ok: true },
      { headers: { "Set-Cookie": cookie, "X-Internal": "hidden" } },
    ),
  );
  const r = await call("nodes/New%20York/test", post);
  const [target, options] = mock.mock.calls[0].arguments;
  assert.equal(String(target), env.PANEL_URL + "api/nodes/New%20York/test");
  assert.equal(options.headers.get("cookie"), "vpn_session=test");
  assert.equal(options.redirect, "manual");
  assert.equal(r.headers.get("set-cookie"), cookie);
  assert.equal(r.headers.get("x-internal"), null);
  assert.match(r.headers.get("Cache-Control"), /no-store/);
  assert.equal(r.status, 200);
});
test("passes through QR, login failures and logout, suppresses redirects and origin errors", async (t) => {
  const replies = [
    new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } }),
    Response.json({ error: "Denied" }, { status: 401 }),
    Response.json(
      { ok: true },
      { headers: { "set-cookie": "vpn_session=; Max-Age=0" } },
    ),
    Response.redirect(env.PANEL_URL),
    new Response("hidden"),
  ];
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  assert.equal(await (await call("subs/abc/qr")).text(), "<svg/>");
  assert.equal((await call("login", post)).status, 401);
  assert.match(
    (await call("logout", post)).headers.get("set-cookie"),
    /Max-Age=0/,
  );
  for (let i = 0; i < 2; i++) {
    const r = await call("state");
    assert.equal(r.status, 502);
    assert.doesNotMatch(await r.text(), /hidden/);
  }
});
test("limits logins and caps streamed requests before forwarding", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  assert.equal(
    (
      await call("login", post, {
        ...env,
        LOGIN: { limit: async () => ({ success: false }) },
      })
    ).status,
    429,
  );
  assert.equal(
    (await call("nodes", { ...post, body: "x".repeat(65537) })).status,
    413,
  );
  assert.equal(mock.mock.callCount(), 0);
});
