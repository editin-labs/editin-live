import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

// The API server runs on 4317 in dev. Vite sends /api and /files to it.
// The proxy sets the Host to the API server (it accepts only its own Host) and drops the Origin
// of the Vite page. The token check still applies.
const api = `http://127.0.0.1:${process.env.EDITIN_LIVE_PORT ?? 4317}`;
const proxy: ProxyOptions = {
  target: api,
  changeOrigin: true,
  configure: p => p.on("proxyReq", req => req.removeHeader("origin")),
};

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5317, proxy: { "/api": proxy, "/files": proxy } },
  build: { outDir: "dist" },
});
