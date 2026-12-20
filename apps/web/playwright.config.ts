import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4179",
    channel: "chrome",
    headless: true,
    viewport: { width: 1200, height: 820 },
  },
  webServer: {
    command: "node e2e/server.mjs",
    url: "http://127.0.0.1:4179/",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
