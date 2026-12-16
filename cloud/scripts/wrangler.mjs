// Runs Wrangler with a login of its own, separate from any other Cloudflare account on this PC.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "dev") args.push("--env-file", join(homedir(), ".copperfinch", "cloud.env"));
const r = spawnSync(process.execPath, [join("node_modules", "wrangler", "bin", "wrangler.js"), ...args], { stdio: "inherit",
  env: { ...process.env, XDG_CONFIG_HOME: join(homedir(), ".copperfinch", "config"), WRANGLER_HIDE_BANNER: "true" } });
process.exit(r.status ?? 1);
