"use client";
import { useEffect, useState, useRef } from "react";
import { Button } from "../components/button";
import type { Panel, Live, Save, Country, Link } from "./types";
const tabs = ["Countries", "Subscriptions", "NordVPN", "Settings"];
function values(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}
async function api(path: string, method = "GET", data?: object) {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "X-VPN": "1", "Content-Type": "application/json" },
    body: JSON.stringify(data),
    cache: "no-store",
  });
  const result = await r.json().catch(() => null);
  if (r.status === 401 && path !== "login") throw new Error("Session expired");
  if (!r.ok || !result) throw new Error(result?.error || "Panel unavailable");
  return result;
}
export default function Home() {
  const [panel, set] = useState<Panel>(),
    [live, meter] = useState<Live>(),
    [tab, select] = useState(0),
    [msg, notify] = useState(""),
    [busy, lock] = useState(true),
    [dark, theme] = useState(false);
  const pending = useRef(false);
  function clear() {
    set(undefined);
    meter(undefined);
    select(0);
  }
  function fail(e: unknown) {
    const message = e instanceof Error ? e.message : "Request failed";
    if (message === "Session expired") clear();
    notify(message);
  }
  useEffect(() => {
    theme(
      localStorage.theme
        ? localStorage.theme === "dark"
        : matchMedia("(prefers-color-scheme: dark)").matches,
    );
    let active = true;
    api("me")
      .then((r) => (r.ok ? api("state") : undefined))
      .then((s) => {
        if (active) set(s);
      })
      .catch((e) => {
        if (active) fail(e);
      })
      .finally(() => {
        if (active) lock(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!panel) return;
    let active = true,
      loading = false;
    async function poll() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const x = await api("live");
        if (active) meter(x);
      } catch (e) {
        if (active) {
          meter(undefined);
          fail(e);
        }
      } finally {
        loading = false;
      }
    }
    poll();
    const id = setInterval(poll, 3000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [panel]);
  const save: Save = async (path, data = {}, method = "POST") => {
    if (pending.current) return false;
    pending.current = true;
    lock(true);
    notify("");
    try {
      const result = await api(path, method, data);
      if (path === "logout") clear();
      else if (result.state) set(result.state);
      else if (path === "login" || path === "password") set(await api("state"));
      notify(result.message || "");
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      pending.current = false;
      lock(false);
    }
  };
  const s = panel?.server;
  return (
    <main className={dark ? "dark" : ""}>
      <div className="mx-auto max-w-5xl px-4 pb-20">
        <header className="flex items-center gap-3 py-6">
          <strong className="mr-auto text-xl tracking-tight">
            <img
              className="inline-block"
              src="/mark.svg"
              alt=""
              width="32"
              height="32"
            />{" "}
            ContiNET
          </strong>
          <Button
            onClick={() => {
              localStorage.theme = dark ? "light" : "dark";
              theme(!dark);
            }}
          >
            {dark ? "Light" : "Dark"} mode
          </Button>
          {panel && (
            <Button disabled={busy} onClick={() => save("logout")}>
              Log out
            </Button>
          )}
        </header>
        {msg && (
          <aside role="status" onClick={() => notify("")}>
            {msg}
          </aside>
        )}
        <fieldset disabled={busy}>
          {!panel ? (
            busy ? (
              <p>Connecting…</p>
            ) : (
              <section className="mx-auto mt-24 max-w-sm">
                <h1>Admin sign in</h1>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    save("login", values(e.currentTarget));
                  }}
                >
                  <label>
                    Panel password
                    <input
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      required
                    />
                  </label>
                  <Button type="submit" variant="default">
                    Sign in
                  </Button>
                </form>
              </section>
            )
          ) : (
            <>
              <div className="py-6">
                <p className="text-xs tracking-widest">VPN SERVER</p>
                <h1>
                  {s!.flag} {s!.name}
                </h1>
                <p>
                  {s!.running ? "Running" : "Stopped"} · {panel.nodes.length}{" "}
                  countries · {panel.subs.length} links
                </p>
              </div>
              <nav className="flex flex-wrap gap-2 mb-5">
                {tabs.map((t, i) => (
                  <Button
                    key={t}
                    variant={tab === i ? "default" : "outline"}
                    onClick={() => {
                      select(i);
                      notify("");
                    }}
                  >
                    {t}
                  </Button>
                ))}
              </nav>
              {live && !live.ok && <p>{live.error}</p>}
              {tab === 0 && (
                <Countries
                  panel={panel}
                  live={live?.ok ? live : undefined}
                  save={save}
                />
              )}
              {tab === 1 && (
                <>
                  {panel.subs.map((sub) => (
                    <Subscription
                      key={sub.id}
                      sub={sub}
                      nodes={panel.nodes}
                      stats={live?.ok ? live.subs[sub.id] : undefined}
                      save={save}
                      notify={notify}
                    />
                  ))}
                  <section>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const f = e.currentTarget;
                        if (await save("subs", values(f))) f.reset();
                      }}
                    >
                      <label>
                        New link name
                        <input name="name" required maxLength={40} />
                      </label>
                      <Button type="submit" variant="default">
                        Create link
                      </Button>
                    </form>
                  </section>
                </>
              )}
              {tab === 2 && <Nord nord={panel.nord} save={save} />}
              {tab === 3 && s && (
                <section>
                  <h2>Server details</h2>
                  <p>
                    {s.ip} · {s.domain}:{s.sub_port}
                  </p>
                  <p>
                    VLESS {s.vless_port} · {s.sni}{" "}
                    {s.hy2 && " · Hysteria2 " + s.hy2_port}
                  </p>
                  <p>
                    sing-box {s.version} · ContiNET {s.continet}
                  </p>
                  <h2 className="mt-6">Change password</h2>
                  {s.first_password && <p>Replace your initial password.</p>}
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const f = e.currentTarget,
                        d = values(f);
                      if (d.new !== d.repeat)
                        return notify("Passwords do not match");
                      if (
                        await save("password", {
                          current: d.current,
                          new: d.new,
                        })
                      )
                        f.reset();
                    }}
                  >
                    {["current", "new", "repeat"].map((k, i) => (
                      <label key={k}>
                        {
                          [
                            "Current password",
                            "New password",
                            "Repeat password",
                          ][i]
                        }
                        <input
                          type="password"
                          name={k}
                          required
                          minLength={i ? 8 : 1}
                          autoComplete={i ? "new-password" : "current-password"}
                        />
                      </label>
                    ))}
                    <Button type="submit" variant="default">
                      Update password
                    </Button>
                  </form>
                </section>
              )}
            </>
          )}
        </fieldset>
      </div>
    </main>
  );
}
function Countries({
  panel,
  live,
  save,
}: {
  panel: Panel;
  live?: Live;
  save: Save;
}) {
  const [edit, choose] = useState<string>();
  const nodes = panel.nodes;
  function move(i: number, j: number) {
    const names = nodes.map((n) => n.name);
    [names[i], names[j]] = [names[j], names[i]];
    save("nodes-order", { names });
  }
  function editor(n?: Country) {
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          if (
            await save(
              n ? "nodes/" + encodeURIComponent(n.name) : "nodes",
              values(f),
            )
          ) {
            f.reset();
            choose(undefined);
          }
        }}
      >
        <label>
          Name
          <input
            name="name"
            defaultValue={n && !n.auto ? n.name : ""}
            placeholder={n?.country || "Automatic"}
            maxLength={24}
          />
        </label>
        {!n?.direct && (
          <>
            <label>
              {n ? "New proxy (blank keeps current)" : "SOCKS5 proxy"}
              <input
                name="proxy"
                type="password"
                autoComplete="off"
                placeholder="host:port:user:pass"
                required={!n}
              />
            </label>
            <label>
              Thread limit
              <input
                type="number"
                name="limit"
                min={0}
                max={100000}
                defaultValue={n?.limit || ""}
                placeholder="Unlimited"
              />
            </label>
          </>
        )}
        <Button variant="default" type="submit">
          {n ? "Save" : "Add country"}
        </Button>
        {n && <Button onClick={() => choose(undefined)}>Cancel</Button>}
      </form>
    );
  }
  return (
    <>
      <section>
        {nodes.map((n, i) => {
          const path = "nodes/" + encodeURIComponent(n.name),
            x = live?.nodes[n.name];
          return (
            <article key={n.name}>
              <div className="row">
                <div className="grow">
                  <h2>
                    {n.flag} {n.name}
                  </h2>
                  <p>
                    {n.direct
                      ? "Direct"
                      : n.nord
                        ? "NordVPN · " + n.nord
                        : n.host + ":" + n.port}{" "}
                    {n.exit && " · Exit " + n.exit}
                  </p>
                </div>
                <Button
                  aria-label={"Move " + n.name + " up"}
                  disabled={!i}
                  onClick={() => move(i, i - 1)}
                >
                  ↑
                </Button>
                <Button
                  aria-label={"Move " + n.name + " down"}
                  disabled={i === nodes.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </Button>
                <Button onClick={() => save(path + "/test")}>Test</Button>
                <Button onClick={() => choose(n.name)}>Edit</Button>
                {!n.direct && (
                  <Button
                    variant="destructive"
                    onClick={() =>
                      confirm("Remove " + n.name + " from all links?") &&
                      save(path, {}, "DELETE")
                    }
                  >
                    Delete
                  </Button>
                )}
              </div>
              {x ? (
                <>
                  <p>
                    {x.open} open · {x.idle} idle · {x.peak} peak this hour ·{" "}
                    {x.freed} idle closed today{" "}
                    {x.full_ago != null &&
                      x.full_ago < 3600 &&
                      " · Full " + x.full_ago + "s ago"}
                  </p>
                  {n.limit > 0 && (
                    <>
                      <p>
                        {x.open} / {n.limit} threads
                      </p>
                      <progress value={x.open} max={n.limit} />
                    </>
                  )}
                </>
              ) : (
                <p>{n.limit ? "Thread limit " + n.limit : ""}</p>
              )}
              {edit === n.name && editor(n)}
            </article>
          );
        })}
      </section>
      <section>
        <h2>Add a proxy</h2>
        {editor()}
      </section>
    </>
  );
}
function Subscription({
  sub,
  nodes,
  stats,
  save,
  notify,
}: {
  sub: Link;
  nodes: Country[];
  stats?: Live["subs"][string];
  save: Save;
  notify: (msg: string) => void;
}) {
  const [qr, show] = useState(false),
    path = "subs/" + sub.id;
  const used = stats?.used ?? sub.usage.used,
    gb = used / 2 ** 30;
  return (
    <section>
      <div className="row">
        <h2 className="grow">{sub.name}</h2>
        <Button
          onClick={() => {
            const name = prompt("Link name", sub.name)?.trim();
            if (name) save(path, { name });
          }}
        >
          Rename
        </Button>
        <Button
          onClick={() => {
            if (
              confirm(
                "Replace the URL and keys? Existing devices will lose access.",
              )
            ) {
              show(false);
              save(path + "/reset");
            }
          }}
        >
          Rotate keys
        </Button>
        <Button
          variant="destructive"
          onClick={() =>
            confirm("Delete " + sub.name + " and revoke access?") &&
            save(path, {}, "DELETE")
          }
        >
          Delete
        </Button>
      </div>
      <div className="row my-4">
        <input
          className="flex-1"
          aria-label="Subscription URL"
          readOnly
          value={sub.url}
          onFocus={(e) => e.target.select()}
        />
        <Button
          onClick={() =>
            navigator.clipboard.writeText(sub.url).then(
              () => notify("Copied"),
              () => notify("Select the URL and copy manually"),
            )
          }
        >
          Copy
        </Button>
        <Button onClick={() => show(!qr)}>QR</Button>
      </div>
      {qr && (
        <img
          alt="Subscription QR"
          width="240"
          src={"/api/" + path + "/qr"}
          onError={() => {
            show(false);
            notify("QR unavailable. Check qrencode on the server.");
          }}
        />
      )}
      <p>
        {gb.toFixed(3)} GB used{" "}
        {sub.quota_gb
          ? "of " +
            sub.quota_gb +
            " GB · " +
            (gb >= sub.quota_gb
              ? "Out of data"
              : (sub.quota_gb - gb).toFixed(3) + " GB left") +
            " · Resets " +
            sub.usage.reset
          : "since " + sub.usage.start + " · Unlimited"}
      </p>
      {sub.quota_gb > 0 && <progress value={gb} max={sub.quota_gb} />}
      {stats && (
        <>
          <p>{stats.devices.length} devices connected</p>
          {stats.devices.map(([ip, c, idle]) => (
            <p key={ip}>
              {ip} · {c} connections · idle {idle}s
            </p>
          ))}
          {stats.refused.map(([ip, s]) => (
            <p key={ip}>
              {ip} refused {s}s ago
            </p>
          ))}
        </>
      )}
      <div className="row my-4">
        {nodes.map((n) => (
          <label key={n.name}>
            <input
              type="checkbox"
              checked={sub.nodes.includes(n.name)}
              onChange={(e) =>
                save(path, {
                  nodes: nodes
                    .map((n) => n.name)
                    .filter((k) =>
                      k === n.name ? e.target.checked : sub.nodes.includes(k),
                    ),
                })
              }
            />{" "}
            {n.flag} {n.name}
          </label>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          checked={sub.auto}
          onChange={(e) => save(path, { auto: e.target.checked })}
        />{" "}
        Auto-add new countries
      </label>
      <details>
        <summary>Limits and usage</summary>
        <p>
          Devices are counted by IP. Leave limits blank for unlimited access.
        </p>
        <form
          key={[sub.devices, sub.quota_gb, sub.reset_day].join("-")}
          onSubmit={(e) => {
            e.preventDefault();
            save(path, values(e.currentTarget));
          }}
        >
          <label>
            Devices
            <input
              type="number"
              min="0"
              max="1000"
              name="devices"
              defaultValue={sub.devices || ""}
            />
          </label>
          <label>
            Monthly GB
            <input
              type="number"
              min="0"
              step="0.01"
              name="quota_gb"
              defaultValue={sub.quota_gb || ""}
            />
          </label>
          <label>
            Reset day
            <input
              type="number"
              min="1"
              max="28"
              required
              name="reset_day"
              defaultValue={sub.reset_day}
            />
          </label>
          <Button type="submit" variant="default">
            Save limits
          </Button>
          <Button
            onClick={() =>
              confirm("Clear this month’s usage?") &&
              save(path + "/usage-reset")
            }
          >
            Reset usage
          </Button>
        </form>
      </details>
    </section>
  );
}
function Nord({ nord, save }: { nord: Panel["nord"]; save: Save }) {
  const [edit, change] = useState(false);
  return (
    <section>
      <h2>NordVPN</h2>
      <details>
        <summary>About service credentials</summary>
        <p>
          Use the manual setup service credentials from Nord Account. Each
          selected location adds a SOCKS5 country.
        </p>
      </details>
      <label>
        <input
          type="checkbox"
          checked={nord.active}
          onChange={(e) => {
            const active = e.target.checked;
            if (
              active ||
              !nord.places.some((p) => p.node) ||
              confirm("Remove all NordVPN countries from subscriptions?")
            )
              save("nord", { active });
          }}
        />{" "}
        Enable NordVPN
      </label>
      {nord.active &&
        (!nord.credentials || edit ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = e.currentTarget;
              if (await save("nord/login", values(f))) {
                f.reset();
                change(false);
              }
            }}
          >
            <label>
              Service username
              <input required autoComplete="off" name="user" />
            </label>
            <label>
              Service password
              <input type="password" required autoComplete="off" name="pass" />
            </label>
            <Button type="submit" variant="default">
              Save credentials
            </Button>
            {edit && <Button onClick={() => change(false)}>Cancel</Button>}
          </form>
        ) : (
          <>
            <div className="grid gap-4 my-6 sm:grid-cols-2">
              {nord.places.map((p) => (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    checked={!!p.node}
                    onChange={(e) =>
                      save("nord/places/" + p.id, { on: e.target.checked })
                    }
                  />{" "}
                  {p.flag} {p.label} {p.node}
                </label>
              ))}
            </div>
            <Button onClick={() => change(true)}>Change credentials</Button>
          </>
        ))}
    </section>
  );
}
