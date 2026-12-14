import { defineConfig } from "@playwright/test";
export default defineConfig({
  testMatch:"**/*.spec.ts",
  use: {
    baseURL: "https://fixture.test",
    channel: process.env.CHROME_CHANNEL,
  },
  projects: [
    { name: "desktop" },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
