import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API server runs on 4317 in dev. Vite sends /api and /files to it.
const api = `http://127.0.0.1:${process.env.EDITIN_LIVE_PORT ?? 4317}`;

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5317, proxy: { "/api": api, "/files": api } },
  build: { outDir: "dist" },
});
