import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import app from "../worker.ts";

test(
  "Python signs the session and accepts the cookie returned via the Worker",
  { timeout: 15000 },
  async (t) => {
    const server = spawn("python3", ["-B", "tests/origin.py"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    t.after(() => server.kill());
    const [port] = await Promise.race([
      once(server.stdout, "data"),
      once(server, "exit").then(() => {
        throw Error("Python panel failed to start");
      }),
    ]);
    const fetchOrigin = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, init) =>
      fetchOrigin(
        "http://127.0.0.1:" +
          String(port).trim() +
          url.pathname.slice("/panel".length),
        init,
      ),
    );
    const env = {
      PANEL_URL: "https://origin.example/panel/",
      LOGIN: { limit: async () => ({ success: true }) },
    };
    const origin = "https://admin.example";
    const call = (path, init) =>
      app.request(origin + "/api/" + path, init, env);
    const headers = { origin, "X-VPN": "1" };
    assert.equal((await (await call("me")).json()).ok, false);
    const result = await call("login", {
      method: "POST",
      headers,
      body: JSON.stringify({ password: "fixture" }),
    });
    assert.equal(result.status, 200);
    const cookie = result.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
    headers.Cookie = cookie.split(";")[0];
    assert.equal((await (await call("me", { headers })).json()).ok, true);
    const logout = await call("logout", { method: "POST", headers });
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  },
);
