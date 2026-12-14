import { defineConfig } from "@playwright/test";
export default defineConfig({
  webServer: {
    command: "python3 -m http.server 4187 --bind 127.0.0.1 --directory out",
    url: "http://127.0.0.1:4187",
  },
  use: {
    baseURL: "http://127.0.0.1:4187",
    channel: process.env.CHROME_CHANNEL,
  },
  projects: [
    { name: "desktop" },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
