// Dev mode: the API server (restarts on change) and Vite (hot reload) side by side.
// Open the Vite address. Vite sends /api and /files to the API server.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

const port = process.env.EDITIN_LIVE_PORT ?? "4317";
// One token for the API server, so the Vite page can use it too.
const token = process.env.EDITIN_LIVE_TOKEN || randomBytes(24).toString("base64url");
const env = { ...process.env, EDITIN_LIVE_PORT: port, EDITIN_LIVE_TOKEN: token };
console.log(`Open http://localhost:5317/?token=${token}`);
const run = (cmd, args) => spawn(cmd, args, { stdio: "inherit", env, shell: process.platform === "win32" });

const children = [run("tsx", ["watch", "--clear-screen=false", "server.ts"]), run("vite", [])];
const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", code => code && stop());
