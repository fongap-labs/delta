import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Standalone test config (kept separate from vite.config.ts so the production `vite build` is
// untouched). Reused by later frontend phases — add new `*.test.tsx` files under src/.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@delta/i18n": path.resolve(process.cwd(), "../../packages/i18n"),
      // packages/i18n sits outside this root; vite 8's resolver no longer falls back to the
      // config root's node_modules, so pin react to this package's copy explicitly.
      react: path.resolve(process.cwd(), "node_modules/react"),
      "react/jsx-runtime": path.resolve(process.cwd(), "node_modules/react/jsx-runtime.js"),
      "react/jsx-dev-runtime": path.resolve(process.cwd(), "node_modules/react/jsx-dev-runtime.js"),
    },
  },
  server: {
    fs: { allow: [path.resolve(process.cwd(), "../..")] },
  },
  test: {
    environment: "jsdom",
    // One jsdom per worker instead of one per file. Isolation is kept (each file gets a
    // fresh context) but the environment is created once per worker, which was the
    // dominant cost of the suite.
    pool: "vmThreads",
    include: ["src/**/*.test.{ts,tsx,mjs}", "../../packages/i18n/**/*.test.{ts,tsx}"],
    // React 19's DEV build reads `window.event` at the entry of deferred Scheduler
    // tasks, so a task queued near the end of a file can fire after jsdom is torn
    // down and fail the whole run with an unhandled "window is not defined" even
    // though every test passed (https://github.com/react/react/issues/37100).
    // Ignore only that specific upstream error; anything else still fails.
    onUnhandledError(error) {
      const stack = typeof error.stack === "string" ? error.stack : "";
      if (error.message.includes("window is not defined") && stack.includes("react-dom")) {
        return false;
      }
    },
  },
});
