import { defineConfig } from "@playwright/test";

// The console talks to the headless HTTP control plane; the test intercepts
// those requests in the browser, so no Runtime is needed for the UI contract.
export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:5200",
    headless: true,
  },
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:5200",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
