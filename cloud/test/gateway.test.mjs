// Runs the real Worker code against an in-memory SQLite database and fake AI providers.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { passwordHash } from "../src/crypto.js";
import { PROVIDERS, ROUTES, inputTokens } from "../src/providers.js";

const ORIGIN = "https://gw.test", EMAIL = "owner@example.com", PASSWORD = "correct horse 42";
const schema = ["0001_init", "0002_activity", "0003_memory", "0004_search", "0005_key_caps", "0006_drop_allowance_share", "0007_refunds_sliding_minute", "0008_bots", "0009_held"].map(f => readFileSync(new URL(`../migrations/${f}.sql`, import.meta.url), "utf8")).join("\n");
let env, calls, replies, pending, cookie;

function d1() {
  const db = new DatabaseSync(":memory:"); db.exec(schema);
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) }, results: [] }),
    exec: () => ({ results: /^\s*SELECT|RETURNING/i.test(sql) ? db.prepare(sql).all(...args) : (db.prepare(sql).run(...args), []) }),
  });
  return { prepare, batch: async list => list.map(s => s.exec()), raw: db };
}
const answer = (text = "hi") => Response.json({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } });
const call = async (path, { method = "POST", body, headers = {}, key, as } = {}) => {
  const h = { ...headers }; if (key) h.Authorization = "Bearer " + key; if (as) { h.Cookie = as; h.Origin ??= ORIGIN; }
  const r = await worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), env, { waitUntil: p => pending.push(p) });
  const text = await r.text(); await Promise.all(pending); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
};
const login = (password = PASSWORD, email = EMAIL, ip = "1.1.1.1") => call("/api/login", { body: { email, password }, headers: { Origin: ORIGIN, "CF-Connecting-IP": ip } });
const newKey = async (o = {}) => (await call("/api/keys", { as: cookie, body: { name: "app", kind: "live", daily_limit: 50, per_minute: 50, ...o } })).data.key;
const provider = (name, value) => call("/api/providers/" + name, { method: "PUT", as: cookie, body: { value } });
const ask = (key, extra = {}) => call("/v1/chat/completions", { key, body: { model: "qwen-free", messages: [{ role: "user", content: "hello" }], ...extra } });

beforeEach(async () => {
  calls = []; pending = []; replies = {};
  globalThis.fetch = async (url, init) => { const name = /nvidia|openrouter|tavily/.exec(url)[0]; calls.push({ name, url, body: JSON.parse(init.body), auth: init.headers.Authorization, headers: init.headers }); return (replies[name] ?? answer)(); };
  env = { DB: d1(), ADMIN_EMAIL: EMAIL, PASSWORD_SALT: "salt", PASSWORD_HASH: await passwordHash(PASSWORD, "salt"), MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
    AI: { run: async (model, body) => { calls.push({ name: "cloudflare", model, body }); return (replies.cloudflare ?? answer)(); } } };
  cookie = (await login()).headers.get("Set-Cookie").split(";")[0];
});

test("login: right details work, wrong ones look identical, cookie is protected", async () => {
  const ok = await login(); assert.equal(ok.status, 200);
  for (const f of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(ok.headers.get("Set-Cookie").includes(f));
  const a = await login("wrong password"), b = await login(PASSWORD, "other@example.com");
  assert.deepEqual([a.status, a.data], [401, b.data]);
});
test("login: guessing is blocked, even with the right password afterwards", async () => {
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => login("guess" + i, EMAIL, "9.9.9.9")));
  assert.equal(tries.filter(t => t.status === 401).length, 5);
  assert.equal((await login(PASSWORD, EMAIL, "9.9.9.9")).status, 429);
  assert.equal((await login()).status, 200);
});
test("login: one address hammering cannot lock the owner out", async () => {
  for (let i = 0; i < 150; i++) await login("guess" + i, EMAIL, "6.6.6.6");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM logins WHERE who = '6.6.6.6'").get().n, 5, "blocked attempts are not recorded");
  assert.equal((await login()).status, 200);
  for (let i = 0; i < 25; i++) for (let j = 0; j < 5; j++) await login("guess", EMAIL, "7.7.7." + i);
  assert.equal((await login(PASSWORD, EMAIL, "8.8.8.8")).status, 429, "many addresses together still hit the overall limit");
});
test("dashboard API needs a session and our own origin", async () => {
  for (const [m, p] of [["GET", "/api/overview"], ["POST", "/api/keys"], ["PUT", "/api/providers/nvidia"], ["DELETE", "/api/keys/1"], ["POST", "/api/chat"]])
    assert.equal((await call(p, { method: m, headers: { Origin: ORIGIN } })).status, 401, p);
  assert.equal((await call("/api/keys", { as: cookie, headers: { Origin: "https://evil.example" } })).status, 403);
  const key = await newKey(); assert.equal((await call("/api/overview", { method: "GET", key })).status, 401);
  await call("/api/logout", { as: cookie }); assert.equal((await call("/api/overview", { method: "GET", as: cookie })).status, 401);
});
test("keys: stored hashed, shown once, revocable", async () => {
  const key = await newKey(); assert.match(key, /^cf_live_[0-9a-f]{48}$/);
  assert.ok(!JSON.stringify(env.DB.raw.prepare("SELECT * FROM keys").all()).includes(key));
  assert.ok(!JSON.stringify((await call("/api/overview", { method: "GET", as: cookie })).data).includes(key));
  assert.equal((await ask(key)).status, 200);
  assert.equal((await ask(key.slice(0, -1) + (key.endsWith("0") ? "1" : "0"))).status, 401);
  assert.equal((await ask()).status, 401);
  await call("/api/keys/1", { method: "DELETE", as: cookie }); assert.equal((await ask(key)).status, 401);
});
test("live keys reach NVIDIA only through qwen4-free, test keys reach only NVIDIA", async () => {
  for (const [model, list] of Object.entries(ROUTES.live)) if (model !== "qwen4-free") assert.ok(list.every(t => t.provider !== "nvidia"), model);
  await provider("nvidia", "nvapi-secret-123"); const live = await newKey(), tester = await newKey({ kind: "test" });
  replies.cloudflare = () => new Response("down", { status: 500 });
  for (const model of ["qwen-free", "fast-free", "qwen/qwen4-35b-a3b", "nvidia"]) await ask(live, { model, kind: "test", provider: "nvidia" });
  assert.ok(calls.length && calls.every(c => c.name !== "nvidia"));
  calls.length = 0; assert.equal((await ask(tester)).headers.get("X-Provider"), "nvidia"); assert.deepEqual(calls.map(c => c.name), ["nvidia"]);
});
test("limits hold under parallel requests", async () => {
  const day = await newKey({ daily_limit: 3 }), minute = await newKey({ per_minute: 4 });
  const count = async k => (await Promise.all(Array.from({ length: 15 }, () => ask(k)))).filter(r => r.status === 200).length;
  assert.equal(await count(day), 3); assert.equal(await count(minute), 4);
  assert.ok(Number((await ask(day)).headers.get("Retry-After")) > 0);
});
test("removed providers are gone: no route names one, and no key can be saved for one", async () => {
  for (const kind of Object.values(ROUTES)) for (const list of Object.values(kind)) assert.ok(list.every(t => Object.hasOwn(PROVIDERS, t.provider)));
  for (const name of ["groq", "local"]) assert.equal((await provider(name, "some-secret-123")).status, 404, name);
});
test("qwen4-free: without an NVIDIA key, live goes only to OpenRouter, and fails cleanly without its key", async () => {
  const key = await newKey(); calls.length = 0;
  assert.equal((await ask(key, { model: "qwen4-free" })).status, 503); assert.equal(calls.length, 0);
  await provider("openrouter", "sk-or-secret-1");
  assert.equal((await ask(key, { model: "qwen4-free" })).headers.get("X-Provider"), "openrouter");
  assert.deepEqual(calls.map(c => [c.name, c.body.model]), [["openrouter", "qwen/qwen4-35b-a3b"]]);
});
test("qwen4-free: live tries NVIDIA first, then OpenRouter if NVIDIA fails", async () => {
  assert.deepEqual(ROUTES.live["qwen4-free"].map(t => t.provider), ["nvidia", "openrouter"]);
  const key = await newKey(); await provider("nvidia", "nvapi-secret-123"); await provider("openrouter", "sk-or-secret-1");
  assert.equal((await ask(key, { model: "qwen4-free" })).headers.get("X-Provider"), "nvidia");
  assert.deepEqual(calls.map(c => [c.url, c.body.model, c.auth]), [["https://integrate.api.nvidia.com/v1/chat/completions", "qwen/qwen4-35b-a3b", "Bearer nvapi-secret-123"]]);
  for (const down of [() => new Response("slow down", { status: 429 }), () => { throw new Error("unreachable"); }]) {
    calls.length = 0; replies.nvidia = down;
    assert.equal((await ask(key, { model: "qwen4-free" })).headers.get("X-Provider"), "openrouter"); assert.deepEqual(calls.map(c => c.name), ["nvidia", "openrouter"]);
  }
});
test("NVIDIA: the Worker secret is used when no key is saved, and a saved key wins", async () => {
  const key = await newKey(), overview = async () => (await call("/api/overview", { method: "GET", as: cookie })).data;
  const nvidia = async () => { const { ready, secret, ends } = (await overview()).providers.find(p => p.name === "nvidia"); return [ready, secret, ends]; };
  const sent = async () => { calls.length = 0; assert.equal((await ask(key, { model: "qwen4-free" })).headers.get("X-Provider"), "nvidia"); return calls.map(c => c.auth); };
  env.DB.raw.exec("INSERT INTO usage (key_id, day, neurons) VALUES (0, date('now'), 9500)"); // Cloudflare is used up, so status depends on NVIDIA
  assert.deepEqual(await nvidia(), [false, false, undefined]); assert.equal((await overview()).status, "none");
  env.NVIDIA_API_KEY = "nvapi-from-secret-9876";
  assert.deepEqual(await nvidia(), [true, true, undefined]); assert.equal((await overview()).status, "live");
  assert.ok(!JSON.stringify(await overview()).includes("nvapi-from-secret")); assert.deepEqual(await sent(), ["Bearer nvapi-from-secret-9876"]);
  await provider("nvidia", "nvapi-saved-1234"); assert.deepEqual(await nvidia(), [true, true, "1234"]); assert.deepEqual(await sent(), ["Bearer nvapi-saved-1234"]);
  await call("/api/providers/nvidia", { method: "DELETE", as: cookie }); assert.deepEqual(await sent(), ["Bearer nvapi-from-secret-9876"]);
  assert.equal((await overview()).providers.filter(p => p.secret).length, 1, "only NVIDIA reads a Worker secret");
});
test("fallback: Cloudflare first, then paid only if enabled", async () => {
  const key = await newKey();
  assert.equal((await ask(key)).headers.get("X-Provider"), "cloudflare", "Cloudflare is now first in the live route");
  replies.cloudflare = () => { throw new Error("3036: daily free allocation used"); };
  const none = await ask(key); assert.equal(none.status, 429);
  await provider("openrouter", "sk-or-secret-1"); assert.equal((await ask(key)).headers.get("X-Provider"), "openrouter");
});
test("activity shows every key's requests, failures and blocks, with filters", async () => {
  const a = await newKey({ name: "alpha", per_minute: 2 }), b = await newKey({ name: "beta" });
  for (let i = 0; i < 6; i++) await ask(a);
  replies.cloudflare = () => new Response("down", { status: 500 }); await ask(b);
  const get = async q => (await call("/api/activity" + q, { method: "GET", as: cookie })).data.rows;
  assert.deepEqual((await get("")).map(r => [r.name, r.status]), [["beta", 502], ["alpha", 429], ["alpha", 200], ["alpha", 200]], "four blocks in a minute are logged once");
  assert.equal((await get("?key=1")).length, 3); assert.equal((await get("?result=failed")).length, 2); assert.equal((await get("?key=1&result=ok")).length, 2);
  const rows = await get(""); assert.deepEqual((await get("?before=" + rows[1].id)).map(r => r.id), rows.slice(2).map(r => r.id));
  const o = (await call("/api/overview", { method: "GET", as: cookie })).data;
  assert.ok(o.keys.find(k => k.name === "alpha").last_used_at > 0); assert.deepEqual(o.usage.map(u => [u.key_id, u.requests, u.failed]), [[1, 2, 0], [2, 1, 1]]);
  assert.equal((await call("/api/activity", { method: "GET" })).status, 401);
});
test("Cloudflare stops before the free allowance runs out", async () => {
  const key = await newKey(); await ask(key);
  const n = env.DB.raw.prepare("SELECT neurons FROM usage").get().neurons; assert.ok(Math.abs(n - 186.4) < 0.1, "usage is metered: " + n);
  env.DB.raw.exec("UPDATE usage SET neurons = 9500"); calls.length = 0;
  assert.equal((await ask(key)).status, 429); assert.equal(calls.length, 0);
});
test("parallel requests cannot overshoot the allowance: the most each can cost is booked first", async () => {
  const key = await newKey(); env.DB.raw.exec("INSERT INTO usage (key_id, day, neurons) VALUES (0, date('now'), 8000)");
  replies.cloudflare = () => new Promise(done => setTimeout(() => done(answer()), 50)); // slow, so all five are in flight together
  const all = await Promise.all(Array.from({ length: 5 }, () => ask(key)));
  assert.deepEqual(all.map(r => r.status).sort(), [200, 429, 429, 429, 429]); assert.equal(calls.filter(c => c.name === "cloudflare").length, 1);
  const total = env.DB.raw.prepare("SELECT SUM(neurons) AS n FROM usage").get().n; assert.ok(Math.abs(total - 8186.3635) < 0.001, "booking swapped for the real cost: " + total);
});
test("a failed answer gives its booking back", async () => {
  replies.cloudflare = () => new Response("down", { status: 500 }); assert.equal((await ask(await newKey())).status, 502);
  assert.equal(env.DB.raw.prepare("SELECT SUM(neurons) AS n FROM usage").get().n, 0);
});
test("an image is estimated by what it costs, not by its data URL's length", () => {
  const n = inputTokens({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + "A".repeat(400000) } }] }] });
  assert.ok(n > 1500 && n < 1800, String(n));
});
test("key cap: max tokens per answer", async () => {
  const capped = await newKey({ max_tokens: 512 }); calls.length = 0;
  assert.equal((await ask(capped, { max_tokens: 4000 })).status, 200); assert.equal(calls[0].body.max_tokens, 512);
  calls.length = 0; await ask(capped, { max_completion_tokens: 100 }); assert.equal(calls[0].body.max_tokens, 100);
  calls.length = 0; await ask(await newKey({ max_tokens: null }), { max_tokens: 8000 }); assert.equal(calls[0].body.max_tokens, 8000, "no cap of the key's own");
  for (const b of [{ max_tokens: 100 }, { max_tokens: 9000 }, { max_tokens: 2.5 }]) assert.equal((await call("/api/keys", { as: cookie, body: { name: "x", kind: "live", daily_limit: 5, per_minute: 5, ...b } })).status, 400, JSON.stringify(b));
  assert.equal((await call("/api/keys/2", { method: "PATCH", as: cookie, body: { daily_limit: 5, per_minute: 5, max_tokens: "" } })).status, 200);
  const k = (await call("/api/overview", { method: "GET", as: cookie })).data.keys.find(k => k.id === 1); assert.equal(k.max_tokens, 512);
  assert.equal((await call("/api/overview", { method: "GET", as: cookie })).data.keys.find(k => k.id === 2).max_tokens, null);
});
test("status counts only providers the routes use", async () => {
  const status = async () => (await call("/api/overview", { method: "GET", as: cookie })).data.status;
  assert.equal(await status(), "live"); await provider("tavily", "tvly-unused-123456");
  env.DB.raw.exec("INSERT INTO usage (key_id, day, neurons) VALUES (0, date('now'), 9500)"); assert.equal(await status(), "none", "a saved key no route uses does not make live ready");
  await provider("nvidia", "nvapi-secret-123"); assert.equal(await status(), "live", "NVIDIA serves live qwen4-free");
  await provider("openrouter", "sk-or-secret-1"); assert.equal(await status(), "live");
});
test("requests no provider answered do not use up the daily limit", async () => {
  const key = await newKey({ daily_limit: 2 }); replies.cloudflare = () => new Response("down", { status: 500 });
  for (let i = 0; i < 4; i++) assert.equal((await ask(key)).status, 502);
  delete replies.cloudflare; assert.equal((await ask(key)).status, 200); assert.equal((await ask(key)).status, 200); assert.equal((await ask(key)).status, 429);
  assert.deepEqual({ ...env.DB.raw.prepare("SELECT requests, failed, refunded FROM usage").get() }, { requests: 6, failed: 4, refunded: 4 }, "failures still show in the stats");
});
test("only known request fields reach the provider, and an unknown model is refused", async () => {
  await provider("openrouter", "sk-or-secret-1"); replies.cloudflare = () => new Response("down", { status: 500 });
  const key = await newKey(); calls.length = 0;
  await ask(key, { n: 5, logprobs: true, temperature: 0.7, tools: [{ type: "function", function: { name: "f" } }] });
  const sent = calls.find(c => c.name === "openrouter").body; assert.equal(sent.n, undefined); assert.equal(sent.logprobs, undefined); assert.equal(sent.temperature, 0.7); assert.equal(sent.tools.length, 1);
  calls.length = 0; const bad = await ask(key, { model: "gpt-4o" }); assert.equal(bad.status, 400); assert.match(bad.data.error.message, /Unknown model "gpt-4o"\. Use qwen-free or fast-free/); assert.equal(calls.length, 0);
  assert.equal((await call("/v1/chat/completions", { key, body: { messages: [{ role: "user", content: "hi" }] } })).headers.get("X-Provider"), "openrouter", "no model means qwen-free");
});
test("the per-minute limit slides, so twice the limit cannot pass across a minute boundary", async () => {
  const realNow = Date.now; let now = Math.floor(realNow() / 60000) * 60000 + 59000; Date.now = () => now; // 1 s before a minute ends
  try {
    const key = await newKey({ per_minute: 4 }), count = async n => (await Promise.all(Array.from({ length: n }, () => ask(key)))).filter(r => r.status === 200).length;
    assert.equal(await count(4), 4); now += 2000; // 1 s into the next minute, the old 4 still count 98%: 3.93, room for 1
    assert.equal(await count(4), 1, "a fixed minute would let 4 more through here");
    const blocked = await ask(key); assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get("Retry-After")) >= 1);
    now += 30000; assert.equal(await count(4), 2, "31 s in, the old 4 count 48% (1.93): with 1 new, room for 2 more");
  } finally { Date.now = realNow; }
});
test("streams pass through unchanged and are counted", async () => {
  const sse = 'data: {"choices":[{"delta":{"content":"hé"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":9}}\n\ndata: [DONE]\n\n';
  replies.cloudflare = () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
  const r = await ask(await newKey(), { stream: true }); assert.equal(r.data, sse);
  assert.deepEqual({ ...env.DB.raw.prepare("SELECT tokens_in, tokens_out FROM usage").get() }, { tokens_in: 7, tokens_out: 9 });
});
test("Cloudflare's non-standard stream ending is converted, across split chunks", async () => {
  const sse = 'data: {"choices":[{"delta":{"content":"hé"}}]}\n\ndata: {"response":"","usage":{"prompt_tokens":58,"completion_tokens":73,"neurons":23.609}}\n\ndata: [DONE]\n\n', raw = new TextEncoder().encode(sse);
  replies.cloudflare = () => new Response(new ReadableStream({ start(c) { for (let i = 0; i < raw.length; i += 7) c.enqueue(raw.slice(i, i + 7)); c.close(); } }));
  const chunks = (await ask(await newKey(), { stream: true })).data.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  assert.equal(chunks[0].choices[0].delta.content, "hé"); assert.deepEqual(chunks[1].choices, []); assert.equal(chunks[1].usage.completion_tokens, 73);
  assert.equal(env.DB.raw.prepare("SELECT neurons FROM usage").get().neurons, 23.609);
});
test("provider keys are encrypted and hidden from errors and the dashboard", async () => {
  await provider("openrouter", "sk-or-topsecret-98765"); replies.openrouter = () => new Response("bad key sk-or-topsecret-98765", { status: 401 });
  replies.cloudflare = () => new Response("down", { status: 500 }); await ask(await newKey()); assert.equal(calls.at(-1).name, "openrouter");
  const dump = ["keys", "log", "provider_keys"].map(t => JSON.stringify(env.DB.raw.prepare(`SELECT * FROM ${t}`).all())).join();
  assert.ok(!dump.includes("topsecret")); assert.ok(!JSON.stringify((await call("/api/overview", { method: "GET", as: cookie })).data).includes("topsecret"));
});
test("bad input gets a clear 400, and prompts are never stored", async () => {
  const key = await newKey(); assert.equal((await ask(key, { messages: [] })).status, 400);
  for (const b of [{ name: "" }, { daily_limit: 0 }, { daily_limit: 1.5 }, { kind: "admin" }]) assert.equal((await call("/api/keys", { as: cookie, body: { name: "x", kind: "live", daily_limit: 5, per_minute: 5, ...b } })).status, 400);
  await ask(key, { messages: [{ role: "user", content: "PRIVATE-PROMPT" }] });
  assert.ok(!JSON.stringify(env.DB.raw.prepare("SELECT * FROM log").all()).includes("PRIVATE-PROMPT"));
});

test("max_tokens must be a positive whole number, on every route and before anything is counted", async () => {
  await provider("nvidia", "nvapi-secret-123"); const key = await newKey({ max_tokens: 512 }), open = await newKey(); calls.length = 0;
  for (const name of ["max_tokens", "max_completion_tokens"]) for (const v of [-1, -100000, 0, 2.5, "100", "abc", true, [5], {}]) for (const k of [key, open]) {
    const r = await ask(k, { [name]: v }); assert.equal(r.status, 400, name + " " + JSON.stringify(v)); assert.equal(r.data.error.message, name + " must be a positive whole number");
  }
  assert.equal((await chat({ max_tokens: -5 })).status, 400, "dashboard chat too"); assert.equal((await ask(open, { max_tokens: 100, max_completion_tokens: -1 })).status, 400);
  assert.equal(calls.length, 0); assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM usage").get().n, 0);
  assert.equal((await ask(key, { max_tokens: null })).status, 200); assert.equal(calls[0].body.max_tokens, 512, "null means not set");
  await ask(open, { max_tokens: 1 }); assert.equal(calls[1].body.max_tokens, 1); await ask(open, { max_tokens: 99999 }); assert.equal(calls[2].body.max_tokens, 8192);
});
test("failover: only after 429, 5xx, a timeout or a network error", async () => {
  await provider("openrouter", "sk-or-secret-1"); await provider("nvidia", "nvapi-secret-123"); const key = await newKey();
  const tried = async (model, first, reply) => { replies = { [first]: reply }; calls.length = 0; const r = await ask(key, { model }); return [r.status, ...calls.map(c => c.name)]; };
  for (const [model, first] of [["qwen-free", "cloudflare"], ["fast-free", "cloudflare"], ["qwen4-free", "nvidia"]]) {
    for (const status of [400, 413, 422, 401, 403, 404]) assert.deepEqual(await tried(model, first, () => new Response("no", { status })), [[400, 413, 422].includes(status) ? (status === 413 ? 413 : 400) : 502, first], model + " " + status);
    for (const status of [429, 500, 502, 503]) assert.deepEqual(await tried(model, first, () => new Response("no", { status })), [200, first, "openrouter"], model + " " + status);
    for (const message of ["timed out", "network down"]) assert.deepEqual(await tried(model, first, () => { throw new Error(message); }), [200, first, "openrouter"], model + " " + message);
  }
  assert.ok(env.DB.raw.prepare("SELECT SUM(neurons) AS n FROM usage").get().n < 0.001, "bookings of refused requests are given back");
});
test("provider error text never reaches the log, the answer or the console", async t => {
  const printed = []; for (const m of ["log", "error", "warn"]) t.mock.method(console, m, (...a) => printed.push(a.join(" ")));
  await provider("openrouter", "sk-or-secret-1"); await provider("nvidia", "nvapi-secret-123"); const key = await newKey(), seen = [];
  const echoes = [...[400, 401, 422, 429, 500].map(status => () => new Response('{"input":"PRIVATE-PROMPT"}', { status })), () => { throw new Error("PRIVATE-PROMPT"); }];
  for (const e of echoes) { replies = { cloudflare: e, nvidia: e, openrouter: e, tavily: e }; for (const model of ["qwen-free", "qwen4-free"]) seen.push((await ask(key, { model })).data); seen.push((await chat({ search: true })).data); await mem("POST", "/learn", { text: "hello" }); }
  const log = env.DB.raw.prepare("SELECT * FROM log").all(); assert.ok(log.length >= 20);
  assert.ok(!JSON.stringify([log, seen, printed]).includes("PRIVATE-PROMPT"));
  assert.ok(log.some(r => r.note === "cloudflare: HTTP 400 request rejected"), "status, provider and a fixed label are kept"); assert.ok(log.some(r => r.note === "cloudflare: unreachable | openrouter: unreachable"));
});

/* Memory */
const mem = (method, path = "", body) => call("/api/memory" + path, { method, as: cookie, body });
const facts = async () => (await mem("GET")).data.facts.map(f => f.text);
const says = o => () => Response.json({ choices: [{ message: { content: typeof o === "string" ? o : JSON.stringify(o) } }], usage: { prompt_tokens: 600, completion_tokens: 30 } });
const learn = async (reply, text = "hello") => { replies.cloudflare = says(reply); return (await mem("POST", "/learn", { text })).data; };
const chat = (extra = {}) => call("/api/chat", { as: cookie, body: { kind: "live", model: "qwen-free", messages: [{ role: "system", content: "Be strict." }, { role: "user", content: "hi" }], ...extra } });

test("memory: needs a session, and facts are stored encrypted", async () => {
  for (const [m, p] of [["GET", ""], ["POST", ""], ["PUT", ""], ["DELETE", ""], ["POST", "/learn"], ["DELETE", "/1"]]) assert.equal((await call("/api/memory" + p, { method: m, headers: { Origin: ORIGIN } })).status, 401);
  await mem("POST", "", { text: "Lives in Pune." }); assert.deepEqual(await facts(), ["Lives in Pune."]);
  assert.ok(!JSON.stringify(env.DB.raw.prepare("SELECT * FROM memories").all()).includes("Pune"));
});
test("memory: goes to live dashboard chats only", async () => {
  await provider("nvidia", "nvapi-secret-123"); await mem("POST", "", { text: "Lives in Pune." }); const key = await newKey(), tester = await newKey({ kind: "test" });
  calls.length = 0; await chat(); const sent = calls[0].body.messages;
  assert.equal(sent.length, 2); assert.match(sent[0].content, /^Be strict\.[\s\S]*Lives in Pune\./);
  calls.length = 0; await chat({ messages: [{ role: "user", content: "hi" }] }); assert.deepEqual(calls[0].body.messages.map(m => m.role), ["system", "user"]);
  calls.length = 0; await chat({ kind: "test" }); await ask(key); await ask(tester); await mem("PUT", "", { on: false }); await chat();
  assert.equal(calls.length, 4); assert.ok(!JSON.stringify(calls).includes("Pune"));
});
test("memory: never goes to NVIDIA through live qwen4-free, but does go to fast-free", async () => {
  await provider("nvidia", "nvapi-secret-123"); await provider("openrouter", "sk-or-secret-1"); await mem("POST", "", { text: "Lives in Pune." }); calls.length = 0;
  assert.equal((await chat({ model: "qwen4-free" })).headers.get("X-Provider"), "nvidia"); assert.equal(calls[0].body.messages[0].content, "Be strict.");
  replies.nvidia = () => new Response("slow", { status: 429 }); await chat({ model: "qwen4-free" });
  assert.deepEqual(calls.map(c => c.name), ["nvidia", "nvidia", "openrouter"]); assert.ok(!JSON.stringify(calls).includes("Pune"));
  for (const model of ["fast-free", "qwen-free", undefined, null]) { calls.length = 0; await chat({ model }); assert.equal(calls[0].name, "cloudflare"); assert.ok(JSON.stringify(calls[0].body).includes("Pune"), String(model)); }
  for (const model of ["constructor", "__proto__", 5]) assert.equal((await chat({ model })).status, 400);
});
test("memory: learns, updates and forgets", async () => {
  assert.deepEqual((await learn({ save: [{ text: "Lives in Pune.", replaces: null }, { text: "Is an AI engineer.", replaces: null }], forget: [] })).saved, ["Lives in Pune.", "Is an AI engineer."]);
  assert.deepEqual((await learn({ save: [{ text: "lives in pune.", replaces: null }], forget: [] })).saved, [], "no duplicates");
  await learn({ save: [{ text: "Lives in Mumbai.", replaces: 1 }], forget: [] }); assert.deepEqual(await facts(), ["Lives in Mumbai.", "Is an AI engineer."]);
  assert.deepEqual((await learn({ save: [], forget: [1, 99] })).forgotten, ["Lives in Mumbai."]); assert.deepEqual(await facts(), ["Is an AI engineer."]);
  for (const how of [f => String(f.id), f => ({ id: f.id }), f => f.text]) { await mem("POST", "", { text: "Likes tea." }); const f = (await mem("GET")).data.facts.at(-1); await learn({ save: [], forget: [how(f)] }); assert.deepEqual(await facts(), ["Is an AI engineer."]); }
});
test("memory: secrets and unreadable replies change nothing", async () => {
  const bad = ["Password is hunter2.", "API key is abc.", "Token sk-abcdefghijklmnopqrstuvwxyz123.", "Phone is 98765 43210.", "Card 4111 1111 1111 1111.", "x".repeat(201), ""];
  await learn({ save: bad.slice(0, 5).map(text => ({ text })) }); await learn({ save: bad.slice(5).map(text => ({ text })) });
  for (const r of ["sorry", "{broken", "[]", '{"save":"x","forget":{"a":1}}', '{"save":[null,5,{"text":7}]}']) await learn(r);
  assert.deepEqual(await facts(), []);
});
test("memory: learning is metered, free only, and stops when off or at 80%", async () => {
  await provider("openrouter", "sk-or-secret-1"); calls.length = 0;
  await learn({ save: [] }); assert.match(calls[0].model, /gemma/);
  assert.deepEqual({ ...env.DB.raw.prepare("SELECT key_id, requests, tokens_in FROM usage").get() }, { key_id: -1, requests: 1, tokens_in: 600 });
  replies.cloudflare = () => new Response("down", { status: 500 }); calls.length = 0;
  assert.equal((await mem("POST", "/learn", { text: "hello" })).data.failed, true); assert.deepEqual(calls.map(c => c.name), ["cloudflare"], "never the paid provider");
  await mem("PUT", "", { on: false }); calls.length = 0; await learn({ save: [{ text: "A." }] }); assert.equal(calls.length, 0);
  await mem("PUT", "", { on: true }); env.DB.raw.exec("UPDATE usage SET neurons = 7600"); assert.equal((await learn({ save: [{ text: "A." }] })).paused, true); assert.equal(calls.length, 0);
});
test("memory: size limit, editing and deleting", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await mem("POST", "", { text: i + "y".repeat(199) })).status, 200);
  assert.equal((await mem("POST", "", { text: "more" })).status, 400); assert.equal((await learn({ save: [{ text: "more" }] })).full, true);
  assert.equal((await mem("PATCH", "/1", { text: "Short." })).status, 200); assert.equal((await facts())[0], "Short.");
  assert.equal((await mem("PATCH", "/99", { text: "x" })).status, 404); assert.equal((await mem("POST", "", { text: " " })).status, 400);
  await mem("DELETE", "/1"); assert.equal((await facts()).length, 9); await mem("DELETE"); assert.deepEqual(await facts(), []);
});

/* Bots */
const bot = (method, path = "", body) => call("/api/bots" + path, { method, as: cookie, body });
const makeBot = async (name = "Dealership") => (await bot("POST", "", { name })).data.id;
const save = (id, o = {}) => bot("PATCH", "/" + id, { name: "Dealership", model: "qwen-free", system_prompt: "", knowledge: "", ...o });

test("bots: need a session and our own origin", async () => {
  for (const [m, p] of [["GET", ""], ["POST", ""], ["GET", "/1"], ["PATCH", "/1"], ["DELETE", "/1"], ["POST", "/1/test"]])
    assert.equal((await call("/api/bots" + p, { method: m, headers: { Origin: ORIGIN } })).status, 401, m + p);
  const id = await makeBot();
  assert.equal((await call("/api/bots/" + id, { method: "PATCH", as: cookie, headers: { Origin: "https://evil.example" }, body: {} })).status, 403);
});
test("bots: create, list, edit and delete", async () => {
  const id = await makeBot("Sharma Motors");
  const list = (await bot("GET")).data; assert.deepEqual(list.models, ["qwen-free", "fast-free", "qwen4-free"]);
  const row = list.bots.find(b => b.id === id); assert.equal(row.name, "Sharma Motors"); assert.equal(row.model, "qwen-free"); assert.equal(row.max_tokens, 1024);
  assert.equal((await save(id, { name: "Sharma Motors", system_prompt: "Be brief.", knowledge: "Open 10-7. Creta in stock at 11 lakh.", model: "fast-free", max_tokens: 512 })).status, 200);
  const got = (await bot("GET", "/" + id)).data.bot;
  assert.deepEqual([got.system_prompt, got.knowledge, got.model, got.max_tokens], ["Be brief.", "Open 10-7. Creta in stock at 11 lakh.", "fast-free", 512]);
  assert.equal((await bot("DELETE", "/" + id)).status, 200); assert.equal((await bot("GET", "/" + id)).status, 404);
  assert.equal((await bot("DELETE", "/" + id)).status, 404);
});
test("bots: input is validated", async () => {
  assert.equal((await bot("POST", "", { name: "  " })).status, 400);
  const id = await makeBot();
  assert.equal((await save(id, { model: "gpt-4o" })).status, 400);
  assert.equal((await save(id, { knowledge: "x".repeat(40001) })).status, 400);
  assert.equal((await save(id, { system_prompt: "x".repeat(6001) })).status, 400);
  assert.equal((await save(id, { max_tokens: 100 })).status, 400);
  assert.equal((await bot("PATCH", "/999999", { name: "x", model: "qwen-free" })).status, 404);
  assert.equal((await bot("POST", "/999999/test", { messages: [{ role: "user", content: "hi" }] })).status, 404);
});
test("bots: test chat sends prompt + knowledge as a grounded system message, through the free Live route", async () => {
  await provider("nvidia", "nvapi-secret-123"); // available, but a bot test must never use it
  const id = await makeBot();
  await save(id, { system_prompt: "You are Sharma Motors' assistant.", knowledge: "Open 10-7. Creta at 11 lakh.", model: "qwen-free" });
  calls.length = 0;
  const r = await bot("POST", "/" + id + "/test", { messages: [{ role: "user", content: "Price of the Creta?" }], stream: false });
  assert.equal(r.status, 200); assert.equal(r.headers.get("X-Provider"), "cloudflare");
  const sent = calls.find(c => c.name === "cloudflare").body.messages;
  assert.equal(sent[0].role, "system"); assert.match(sent[0].content, /You are Sharma Motors' assistant\./);
  assert.match(sent[0].content, /# Knowledge base[\s\S]*Creta at 11 lakh\./); assert.match(sent[0].content, /Never guess or invent/);
  assert.deepEqual(sent.at(-1), { role: "user", content: "Price of the Creta?" });
  assert.ok(calls.every(c => c.name !== "nvidia"), "a bot test never reaches NVIDIA");
  assert.equal(env.DB.raw.prepare("SELECT requests FROM usage WHERE key_id = -3").get().requests, 1, "bot testing is metered on its own key");
  assert.equal((await bot("POST", "/" + id + "/test", { messages: [] })).status, 400);
});
test("bots: a bot on fast-free uses Gemma, and its max-tokens cap reaches the provider", async () => {
  const id = await makeBot(); await save(id, { model: "fast-free", max_tokens: 300 }); calls.length = 0;
  await bot("POST", "/" + id + "/test", { messages: [{ role: "user", content: "hi" }], stream: false });
  const c = calls.find(c => c.name === "cloudflare"); assert.match(c.model, /gemma/); assert.equal(c.body.max_tokens, 300);
});

/* Web search */
const found = (results = [{ title: "Jobs in Pune", url: "https://example.com/jobs", content: "AI engineer, 1 year" }, { title: "Bad", url: "javascript:alert(1)", content: "x" }]) => () => Response.json({ results });
const webChat = (extra = {}) => call("/api/chat", { as: cookie, body: { kind: "live", model: "qwen-free", search: true, messages: [{ role: "user", content: "old" }, { role: "assistant", content: "a" }, { role: "user", content: "AI jobs in Pune" }], ...extra } });
const searched = () => calls.filter(c => c.name === "tavily");

test("web search: off unless asked, keyless without a key, results reach the model", async () => {
  await chat(); assert.equal(searched().length, 0, "no search when the switch is off");
  replies.tavily = found(); const r = await webChat();
  const [s] = searched(); assert.equal(s.body.query, "AI jobs in Pune"); assert.equal(s.headers["X-Tavily-Access-Mode"], "keyless"); assert.equal(s.auth, undefined);
  const sent = calls.find(c => c.name === "cloudflare" && c.body.messages[0].content.includes("Web search results")).body.messages;
  assert.match(sent[0].content, /Jobs in Pune\nhttps:\/\/example\.com\/jobs\nAI engineer, 1 year/); assert.ok(!sent[0].content.includes("javascript:"));
  assert.deepEqual(JSON.parse(decodeURIComponent(r.headers.get("X-Search"))), [{ title: "Jobs in Pune", url: "https://example.com/jobs", content: "AI engineer, 1 year" }]);
  assert.equal(env.DB.raw.prepare("SELECT requests FROM usage WHERE key_id = -2").get().requests, 1);
});
test("web search: a saved key is used, and the key never leaks", async () => {
  await provider("tavily", "tvly-secret-12345"); replies.tavily = () => new Response("bad key tvly-secret-12345", { status: 401 });
  const r = await webChat(); assert.equal(searched()[0].auth, "Bearer tvly-secret-12345"); assert.equal(searched()[0].headers["X-Tavily-Access-Mode"], undefined);
  assert.equal(r.status, 200, "answers without search"); assert.ok(r.headers.get("X-Search-Error"));
  assert.ok(!JSON.stringify(env.DB.raw.prepare("SELECT * FROM log").all()).includes("tvly-secret"));
});
test("web search: a retry reuses the results it was sent back, without searching again", async () => {
  const sent = [{ title: "Node 26", url: "https://nodejs.org/en", content: "Latest: 26.14.0" }, { title: "Bad", url: "javascript:alert(1)" }];
  const r = await webChat({ results: sent }); assert.equal(searched().length, 0);
  const msg = calls.find(c => c.name === "cloudflare").body.messages[0].content; assert.match(msg, /Node 26\nhttps:\/\/nodejs\.org\/en\nLatest: 26\.14\.0/); assert.ok(!msg.includes("javascript:"));
  assert.equal(JSON.parse(decodeURIComponent(r.headers.get("X-Search"))).length, 1);
});
test("web search: limits answer without search and say why", async () => {
  replies.tavily = () => new Response("slow down", { status: 429 });
  const r = await webChat(); assert.equal(r.status, 200); assert.match(decodeURIComponent(r.headers.get("X-Search-Error")), /keyless limit/);
  assert.equal(env.DB.raw.prepare("SELECT refunded FROM usage WHERE key_id = -2").get().refunded, 1, "a failed search does not use up the day's searches");
  env.DB.raw.exec("UPDATE usage SET requests = 40, refunded = 0 WHERE key_id = -2"); calls.length = 0;
  const capped = await webChat(); assert.equal(searched().length, 0); assert.match(decodeURIComponent(capped.headers.get("X-Search-Error")), /40 searches a day/);
});

/* Images */
test("images: passed through to the model with memory and search, and only the text is searched", async () => {
  await mem("POST", "", { text: "Lives in Pune." }); replies.tavily = found();
  const pic = "data:image/jpeg;base64," + "A".repeat(400000), content = [{ type: "text", text: "What is this building?" }, { type: "image_url", image_url: { url: pic } }, { type: "image_url", image_url: { url: pic } }, { type: "image_url", image_url: { url: pic } }];
  const r = await call("/api/chat", { as: cookie, body: { kind: "live", model: "qwen-free", search: true, messages: [{ role: "user", content }] } });
  assert.equal(r.status, 200); assert.equal(searched()[0].body.query, "What is this building?");
  const sent = calls.find(c => c.name === "cloudflare").body.messages;
  assert.deepEqual(sent.at(-1).content, content, "image parts reach the model unchanged"); assert.match(sent[0].content, /Lives in Pune[\s\S]*Web search results/);
});
const lastLog = () => env.DB.raw.prepare("SELECT provider, ok, status, note FROM log ORDER BY id DESC LIMIT 1").get();
const booked = () => { const u = env.DB.raw.prepare("SELECT SUM(neurons) AS neurons, SUM(held) AS held FROM usage").get(); return [u.neurons, u.held]; };
const sseReply = text => () => new Response(text, { headers: { "Content-Type": "text/event-stream" } });
test("HTTP 200 with an error in the body fails over, and is logged as an error", async () => {
  const key = await newKey(), error = { error: { message: "PRIVATE-PROMPT", code: 502 } };
  for (const [stream, bad] of [[false, () => Response.json(error)], [true, () => Response.json(error)], [true, sseReply(": waiting\n\ndata: " + JSON.stringify(error) + "\r\n\r\n")], [true, sseReply("data: " + JSON.stringify(error))]]) {
    await call("/api/providers/openrouter", { method: "DELETE", as: cookie }); replies.cloudflare = bad;
    const failed = await ask(key, { stream }); assert.equal(failed.status, 502); assert.ok(!JSON.stringify(failed.data).includes("PRIVATE"));
    assert.deepEqual({ ...lastLog() }, { provider: null, ok: 0, status: 502, note: "cloudflare: HTTP 200 with an error | openrouter: no key saved" });
    assert.deepEqual(booked(), [0, 0], "the booking is given back");
    await provider("openrouter", "sk-or-secret-1"); assert.equal((await ask(key, { stream })).headers.get("X-Provider"), "openrouter");
  }
  replies.cloudflare = replies.openrouter = () => Response.json({ error: { code: 429 } });
  assert.equal((await ask(key)).data.error.code, "provider_rate_limit");
});
test("HTTP 200 answers without an error pass through whole", async () => {
  const key = await newKey(); await provider("openrouter", "sk-or-secret-1");
  replies.cloudflare = () => Response.json({ error: null, choices: [{ message: { content: 'say {"error": 1}' } }] });
  const r = await ask(key); assert.equal(r.headers.get("X-Provider"), "cloudflare"); assert.equal(r.data.choices[0].message.content, 'say {"error": 1}');
  await provider("nvidia", "nvapi-secret-123");
  const text = ': waiting\n\ndata: {"choices":[{"delta":{"content":"hé"}}]}\n\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n', raw = new TextEncoder().encode(text);
  replies.nvidia = () => new Response(new ReadableStream({ start(c) { for (const b of raw) c.enqueue(Uint8Array.of(b)); c.close(); } }), { headers: { "Content-Type": "text/event-stream" } });
  assert.equal((await ask(key, { model: "qwen4-free", stream: true })).data, text);
});
test("a saved key that cannot be decrypted is skipped, not a 500", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const key = await newKey(); await provider("nvidia", "nvapi-secret-123"); await provider("openrouter", "sk-or-secret-1"); await provider("tavily", "tvly-secret-123");
  env.DB.raw.exec("UPDATE provider_keys SET secret = 'corrupt' WHERE provider = 'nvidia'");
  assert.equal((await ask(key, { model: "qwen4-free" })).headers.get("X-Provider"), "openrouter");
  assert.match(warn.mock.calls[0].arguments[0], /cannot be decrypted.*nvidia/);
  env.MASTER_KEY = Buffer.alloc(32, 8).toString("base64"); calls.length = 0;
  const r = await ask(key, { model: "qwen4-free" }); assert.deepEqual([r.status, r.data.error.code, calls.length], [503, "provider_key", 0]); assert.match(r.data.error.message, /cannot be read/);
  assert.equal(lastLog().note, "nvidia: saved key cannot be read | openrouter: saved key cannot be read");
  assert.equal(env.DB.raw.prepare("SELECT refunded FROM usage WHERE key_id = 1").get().refunded, 1);
  replies.cloudflare = () => new Response("down", { status: 500 }); assert.equal((await ask(key)).status, 502);
  delete replies.cloudflare;
  const chat = await call("/api/chat", { as: cookie, body: { search: true, messages: [{ role: "user", content: "news" }] } });
  assert.equal(chat.status, 200); assert.match(decodeURIComponent(chat.headers.get("X-Search-Error")), /Tavily key cannot be read/);
});
test("login: an IPv6 /64 counts as one network however it is written, IPv4 stays per address", async () => {
  const from = ip => login("guess", EMAIL, ip).then(r => r.status);
  for (let i = 1; i <= 5; i++) assert.equal(await from(`2001:db8::${i}:2:3:4`), 401);
  for (const same of ["2001:db8::9", "2001:0DB8:0:0:ffff::1", "2001:db8:0:0:1:2:3:4"]) assert.equal(await from(same), 429, same);
  for (let i = 0; i < 105; i++) await from("2001:db8::" + i.toString(16));
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM logins").get().n, 5); assert.equal((await login()).status, 200, "the owner is not locked out");
  assert.equal(await from("2001:db8:0:1::1"), 401, "the next /64 is separate"); assert.equal(await from("::1"), 401);
  for (let i = 0; i < 5; i++) await from("5.5.5.5");
  assert.equal(await from("::ffff:5.5.5.5"), 429); assert.equal(await from("5.5.5.6"), 401);
});
test("refusals say what is wrong: allowance, provider limit, size or too many at once", async () => {
  const key = await newKey(), seen = r => [r.status, r.data.error.code], retry = r => Number(r.headers.get("Retry-After"));
  const huge = await ask(key, { messages: [{ role: "user", content: "x".repeat(1200000) }] }); assert.deepEqual(seen(huge), [413, "too_large"]); assert.equal(calls.length, 0);
  assert.deepEqual(seen(await ask(key, { messages: [{ role: "user", content: "x".repeat(2100000) }] })), [413, "too_large"]);
  await provider("nvidia", "nvapi-secret-123");
  for (const [headers, wait] of [[{}, 60], [{ "Retry-After": "7" }, 7], [{ "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }, 60]]) {
    replies.nvidia = () => new Response("slow", { status: 429, headers }); const r = await ask(key, { model: "qwen4-free" });
    assert.deepEqual([...seen(r), retry(r)], [429, "provider_rate_limit", wait]);
  }
  let finish; const gate = new Promise(done => { finish = done; }); replies.cloudflare = () => gate.then(() => answer());
  const running = Array.from({ length: 10 }, () => ask(key).then(r => { if (r.status !== 200) finish(); return r; }));
  const all = await Promise.all(running), refused = all.filter(r => r.status !== 200);
  assert.ok(refused.length && refused.length < 10); for (const r of refused) assert.deepEqual([...seen(r), retry(r)], [429, "busy", 10]);
  assert.equal(booked()[1], 0, "nothing stays held once answers end"); assert.equal((await ask(key)).status, 200);
  for (const used of [() => { throw new Error("3036: daily free allocation used"); }, () => new Response('{"errors":[{"code":3036}]}', { status: 429 })]) { replies.cloudflare = used; assert.deepEqual(seen(await ask(key)), [429, "quota"]); }
  replies.cloudflare = () => { throw new Error("3040: out of capacity"); }; assert.deepEqual(seen(await ask(key)), [429, "provider_rate_limit"]);
  env.DB.raw.exec("INSERT INTO usage (key_id, day, neurons) VALUES (0, date('now'), 9499)");
  const quota = await ask(key); assert.deepEqual(seen(quota), [429, "quota"]); assert.ok(retry(quota) > 0 && retry(quota) <= 86400); assert.match(quota.data.error.message, /00:00 UTC/);
  await provider("openrouter", "sk-or-secret-1"); replies.openrouter = () => new Response("down", { status: 500 }); assert.equal((await ask(key)).status, 502);
  replies.openrouter = () => new Response("bad", { status: 400 }); assert.equal((await ask(key)).status, 400);
});
test("a Cloudflare stream without a final newline keeps its last line", async () => {
  const key = await newKey(), start = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\n';
  replies.cloudflare = sseReply(start + "data: [DONE]"); assert.equal((await ask(key, { stream: true })).data, start + "data: [DONE]\n\n");
  replies.cloudflare = sseReply(start + 'data: {"response":"","usage":{"prompt_tokens":5,"completion_tokens":6}}');
  const { data } = await ask(key, { stream: true }); assert.deepEqual(JSON.parse(data.split("data: ").at(-1)).usage, { prompt_tokens: 5, completion_tokens: 6 }); assert.ok(data.endsWith("\n\n"));
  replies.cloudflare = sseReply(start + 'data: {"response":"cut'); assert.equal((await ask(key, { stream: true })).data, start + 'data: {"response":"cut\n\n'); assert.equal(lastLog().ok, 1);
});
