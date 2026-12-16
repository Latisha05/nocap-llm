// Create or change the dashboard login. Secrets stay outside the repository, in ~/.copperfinch/cloud.env
// Usage: npm run setup   (asks for email and password; ADMIN_EMAIL and ADMIN_PASSWORD variables also work)
import { createInterface } from "node:readline/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { passwordHash, randomToken } from "../src/crypto.js";

const dir = join(homedir(), ".copperfinch"), file = join(dir, "cloud.env");
const old = existsSync(file) ? Object.fromEntries(readFileSync(file, "utf8").split("\n").filter(l => l.includes("=")).map(l => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; })) : {};
const ask = async (q, value) => { if (value) return value; const rl = createInterface({ input: process.stdin, output: process.stdout }); const a = await rl.question(q); rl.close(); return a; };
const email = (await ask("Email: ", process.env.ADMIN_EMAIL)).trim(), password = await ask("Password (visible while typing): ", process.env.ADMIN_PASSWORD);
if (!email.includes("@") || password.length < 10) { console.error("Use a valid email and a password of at least 10 characters."); process.exit(1); }
const salt = randomToken(16);
const values = { ADMIN_EMAIL: email, PASSWORD_SALT: salt, PASSWORD_HASH: await passwordHash(password, salt),
  MASTER_KEY: old.MASTER_KEY || Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64") };
mkdirSync(dir, { recursive: true });
writeFileSync(file, Object.entries(values).map(([k, v]) => `${k}="${v}"`).join("\n") + "\n", { mode: 0o600 });
console.log("Saved to", file, "\nTo use it online: npm run wrangler -- secret bulk \"" + file + "\"");
