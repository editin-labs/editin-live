// Build the npm package "editin-live" in packages/cli.
// The workspace packages (core, mcp, the UI server) are bundled in. Only zod and the MCP SDK stay as
// npm dependencies. The CLI, the MCP server and the UI server are separate entry files, so that the
// "is this the main file?" check of each one keeps its own file name.
//
// Layout of the package:
//   dist/lib/cli.js, mcp.js, ui-server.js and shared chunks
//   dist/lib/ui/      the built web page (apps/ui/dist)
//   assets/fonts/     Inter (the caption renderer finds it at ../../assets from dist/lib)
import { build } from "esbuild";
import { cp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = `${root}packages/cli`;
const lib = `${pkg}/dist/lib`;

await rm(`${pkg}/dist`, { recursive: true, force: true });
await rm(`${pkg}/assets`, { recursive: true, force: true });

execSync("pnpm --filter @editin/live-ui build", { cwd: root, stdio: "inherit" });

await build({
  entryPoints: {
    cli: `${root}packages/cli/src/index.ts`,
    mcp: `${root}packages/mcp/src/index.ts`,
    "ui-server": `${root}apps/ui/server.ts`,
  },
  outdir: lib,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node20",
  external: ["zod", "@modelcontextprotocol/sdk", "@modelcontextprotocol/sdk/*"],
  alias: {
    "@editin/live-core": `${root}packages/core/src/index.ts`,
    "@editin/live-mcp": `${root}packages/mcp/src/index.ts`,
    "@editin/live-ui": `${root}apps/ui/server.ts`,
  },
  logLevel: "warning",
});

// The source starts with a tsx line for development. The package runs with plain Node.
const cli = `${lib}/cli.js`;
const code = (await readFile(cli, "utf8")).replace(/^#!.*\n/, "");
await writeFile(cli, `#!/usr/bin/env node\n${code}`);
await chmod(cli, 0o755);

await cp(`${root}apps/ui/dist`, `${lib}/ui`, { recursive: true });
await cp(`${root}packages/core/assets`, `${pkg}/assets`, { recursive: true });
await cp(`${root}README.md`, `${pkg}/README.md`);
await cp(`${root}LICENSE`, `${pkg}/LICENSE`);
console.log("Built packages/cli for npm.");
