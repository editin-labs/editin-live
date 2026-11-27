// Dev mode: the API server (restarts on change) and Vite (hot reload) side by side.
// Open the Vite address. Vite sends /api and /files to the API server.
import { spawn } from "node:child_process";

const port = process.env.EDITIN_LIVE_PORT ?? "4317";
const env = { ...process.env, EDITIN_LIVE_PORT: port };
const run = (cmd, args) => spawn(cmd, args, { stdio: "inherit", env, shell: process.platform === "win32" });

const children = [run("tsx", ["watch", "--clear-screen=false", "server.ts"]), run("vite", [])];
const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", code => code && stop());
