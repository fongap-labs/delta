import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// `base: "./"` makes built asset URLs relative, so the bundle loads from the `tauri://`
// origin in the desktop shell (absolute `/assets` 404s there); a server-hosted build is
// unaffected. Dev runs on a fixed port (1420) with strictPort so the Tauri webview always
// loads the vite instance Tauri itself spawns (a drifting port would make the window load a
// stale/other server). `tauri.conf.json` devUrl must match this.
export default defineConfig(() => {
  return {
    base: "./",
    plugins: [react(), tailwindcss()],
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
      port: 1420,
      strictPort: true,
      fs: { allow: [path.resolve(process.cwd(), "../..")] },
    },
    // Tauri CLI looks for these; harmless for the browser build.
    clearScreen: false,
    envPrefix: ["VITE_", "TAURI_"],
  };
});
