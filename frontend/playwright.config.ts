import { defineConfig, devices } from "@playwright/test";

// Browser tests against a devnet build of the app (see e2e/run.sh). Not part
// of `just test`: they need a running devnet.
export default defineConfig({
  testDir: "e2e",
  timeout: 8 * 60_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:4317/" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit-iphone", use: { ...devices["iPhone 13"] } },
    { name: "chromium-320", use: { ...devices["Desktop Chrome"], viewport: { width: 320, height: 720 } }, grep: /layout/ },
  ],
});
