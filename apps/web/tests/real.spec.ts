import { expect, test } from "@playwright/test";

// Playwright runs the spec in Node; this project does not depend on @types/node.
declare const process: { env: Record<string, string | undefined> };

// Talks to a real `delta-headless serve` instead of intercepting the transport.
// Opt-in because it needs the built Rust binary and a live server on the Vite
// proxy target (127.0.0.1:8766):
//   DELTA_WEB_REAL_TOKEN=secret npx playwright test tests/real.spec.ts
const token = process.env.DELTA_WEB_REAL_TOKEN;

test.skip(!token, "set DELTA_WEB_REAL_TOKEN and run delta-headless serve on 127.0.0.1:8766");

test("the console connects to a real headless control plane", async ({ page }) => {
  await page.goto("/");

  // A wrong token is refused by the real bearer check. The server field stays
  // empty: the page's own origin is the Vite proxy in front of the control plane.
  await page.getByLabel("Server").fill("");
  await page.getByLabel("Token").fill("definitely-wrong");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("alert")).toContainText("401");

  await page.getByLabel("Token").fill(token!);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
  await expect(page.getByText("No sessions yet.")).toBeVisible();
  await expect(page.getByText("Nothing needs you.")).toBeVisible();
});
