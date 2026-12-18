import { test, expect } from "./fixtures";

// The macOS overlay layout (traffic-light insets) must never apply on Windows —
// Windows keeps its native title bar (alignment bug, 2026-07-21). The platform
// comes from the webview's user agent; these specs simulate each desktop shell.
test("windows platform gets no tauri-overlay layout", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {}; // simulate the desktop shell
    Object.defineProperty(navigator, "userAgent", {
      get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-platform", "windows");
  await expect(page.locator(".app.tauri-overlay")).toHaveCount(0);
});

test("macos platform keeps the overlay layout", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, "userAgent", {
      get: () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });
  });
  await page.goto("/");
  await expect(page.locator(".app.tauri-overlay").first()).toBeVisible();
});
