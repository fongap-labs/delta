import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the console is served by Vite while the control plane runs as a
// separate process, so the browser-facing paths are proxied to it. A production
// deployment serves both from one origin instead (no CORS, no proxy).
const backend = "http://127.0.0.1:8766";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5200,
    strictPort: true,
    proxy: {
      "/control": backend,
      "/events": backend,
      "/inbox": backend,
    },
  },
});
