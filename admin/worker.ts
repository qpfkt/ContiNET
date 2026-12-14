import { Hono } from "hono";
const app = new Hono<{
  Bindings: {
    PANEL_URL: string;
    LOGIN: { limit(input: { key: string }): Promise<{ success: boolean }> };
  };
}>();
const read = /^(me|state|live|subs\/[\w-]+\/qr)$/;
const write =
  /^(login|logout|password|nodes-order|nodes|nodes\/[\w %-]+(\/test)?|subs|subs\/[\w-]+(\/(reset|usage-reset))?|nord|nord\/login|nord\/places\/[\w-]+)$/;
const remove = /^(nodes\/[\w %-]+|subs\/[\w-]+)$/;
app.all("*", async (c) => {
  const req = c.req.raw,
    url = new URL(req.url);
  const path = url.pathname.slice(5);
  const rule = { GET: read, POST: write, DELETE: remove }[req.method];
  if (
    !url.pathname.startsWith("/api/") ||
    !rule?.test(path) ||
    /%(?!20)/i.test(path) ||
    url.search
  )
    return c.notFound();
  if (
    req.method !== "GET" &&
    (req.headers.get("origin") !== url.origin ||
      req.headers.get("x-vpn") !== "1")
  )
    return c.json({ error: "Invalid request" }, 403);
  try {
    if (path === "login") {
      const key = req.headers.get("CF-Connecting-IP") || "local";
      if (!(await c.env.LOGIN.limit({ key })).success)
        return c.json(
          { error: "Too many attempts. Try again in a minute." },
          429,
        );
    }
    const base = new URL(c.env.PANEL_URL);
    if (
      base.protocol !== "https:" ||
      !/^\/[\w-]+\/$/.test(base.pathname) ||
      base.search ||
      base.hash
    )
      throw Error();
    const headers = new Headers({
      "Content-Type": "application/json",
      "X-VPN": "1",
    });
    const session = req.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)(vpn_session=[^;]*)/);
    if (session) headers.set("Cookie", session[1]);
    let body: string | undefined;
    if (req.method === "POST") {
      const reader = req.body?.getReader();
      const decoder = new TextDecoder();
      body = "";
      let size = 0;
      while (reader) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 65536) {
          void reader.cancel();
          return c.json({ error: "Request too large" }, 413);
        }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    }
    const res = await fetch(new URL("api/" + path, base), {
      method: req.method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    const type = res.headers.get("Content-Type") || "";
    if (
      (res.status >= 300 && res.status < 400) ||
      !(
        type.startsWith("application/json") ||
        (path.endsWith("/qr") && type.startsWith("image/svg+xml"))
      )
    )
      throw Error();
    const out = new Headers({
      "Content-Type": type,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    const cookie = res.headers.get("Set-Cookie");
    if (cookie?.startsWith("vpn_session=")) out.set("Set-Cookie", cookie);
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return c.json({ error: "Panel unavailable" }, 502);
  }
});
export default app;
