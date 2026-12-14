import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
test("sign in, manage a link and sign out", async ({ page }) => {
  const state = {
    server: { name: "Demo", running: true },
    nodes: [{ name: "Direct", direct: true, limit: 0 }],
    subs: [
      {
        name: "Family",
        id: "demo",
        url: "https://example.invalid/demo",
        nodes: ["Direct"],
        auto: false,
        quota_gb: 1,
        usage: { used: 0, reset: "2030-01-01" },
      },
    ],
    nord: { active: false, places: [] },
  };
  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname.slice(5);
    if (req.method() === "POST") {
      expect(req.headers()["x-vpn"]).toBe("1");
      writes.push(path);
      if (path === "subs/demo") state.subs[0].auto = req.postDataJSON().auto;
    }
    await route.fulfill({
      json:
        path === "me"
          ? { ok: false }
          : path === "state"
            ? state
            : path === "live"
              ? {
                  ok: true,
                  nodes: {},
                  subs: { demo: { devices: [], refused: [], used: 536870912 } },
                }
              : { ok: true, state },
    });
  });
  await page.route("**/", async (route) => {
    const csp = readFileSync("out/_headers", "utf8").match(
      /Content-Security-Policy: (.+)/,
    )![1];
    await route.fulfill({
      path: "out/index.html",
      headers: { "Content-Security-Policy": csp },
    });
  });
  await page.goto("/");
  await page.getByLabel("Panel password").fill("fixture");
  await page.getByText("Sign in", { exact: true }).click();
  await expect(page.getByText("Direct", { exact: true }).first()).toBeVisible();
  await page.getByText("Subscriptions", { exact: true }).click();
  await expect(page.getByText(/0.500 GB used/)).toBeVisible();
  const autoAdd = page.getByLabel("Auto-add new countries");
  await autoAdd.click();
  await expect(autoAdd).toBeChecked();
  await expect.poll(() => state.subs[0].auto).toBe(true);
  for (const tab of ["Subscriptions", "NordVPN", "Settings", "Countries"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.getByRole("button", { name: /mode$/ }).click();
  await page.getByText("Log out").click();
  await expect(page.getByLabel("Panel password")).toBeVisible();
  expect(writes).toEqual(["login", "subs/demo", "logout"]);
});
