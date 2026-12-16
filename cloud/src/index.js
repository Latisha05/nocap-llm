import { passwordHash, randomToken, same, seal, sha256 } from "./crypto.js";
import { BOT_MODELS, MAX_KNOWLEDGE, MAX_NAME, MAX_PROMPT, botMessages, createBot, deleteBot, getBot, listBots, updateBot } from "./bots.js";
import { applyChanges, clean, learnRequest, listFacts, MAX_CHARS, MAX_FACT, memoryOn, parseChanges, saveFact, setMemory, withMemory } from "./memory.js";
import { NEURON_CAP, PROVIDERS, ROUTES, UnreadableKey, providerKey, route, secretKey } from "./providers.js";
import { lastUserText, tidy, webSearch, withResults } from "./search.js";

const KEY_COLUMNS = "id, name, kind, daily_limit, per_minute, max_tokens";
/** The request fields passed on to providers. Anything else is dropped, so an app cannot, for example, ask for several answers at once on a paid provider. */
const FIELDS = ["messages", "model", "stream", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k", "stop", "seed",
  "presence_penalty", "frequency_penalty", "repetition_penalty", "response_format", "tools", "tool_choice", "chat_template_kwargs"];

const SESSION_DAYS = 7, MAX_BODY = 2_000_000;
const today = () => new Date().toISOString().slice(0, 10);
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
const fail = (status, message, code = "error", headers) => json({ error: { message, type: "copperfinch_error", code } }, status, headers);
class BadRequest extends Error {}
class TooLarge extends Error {}
const untilMidnight = () => 86400 - Math.floor(Date.now() / 1000) % 86400; // seconds until 00:00 UTC, when daily limits reset

async function readJson(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new TooLarge();
  const text = await request.text();
  if (text.length > MAX_BODY) throw new TooLarge();
  let body;
  try { body = JSON.parse(text); } catch { throw new BadRequest("body must be JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  return body;
}

/** Seconds until a sliding minute with `cur` requests this minute and `prev` last minute has room again. */
function minuteWait(cur, prev, limit, now) {
  const left = 1 - (now % 60000) / 60000; // share of last minute still inside the sliding window
  if (cur >= limit) return (left + (1 - limit / cur)) * 60; // into the next minute, until this one weighs little enough
  return prev ? (left - (limit - cur) / prev) * 60 : 1;
}

/** Count this request against the key. Single UPDATE statements, so parallel requests cannot slip past a limit.
 * The per-minute limit is a sliding minute: this minute's requests plus last minute's, weighted by how much of it is still
 * inside the 60 seconds, so twice the limit cannot get through across a minute boundary. */
async function spend(env, key, day) {
  const now = Date.now(), minute = Math.floor(now / 60000), left = 1 - (now % 60000) / 60000;
  // In an UPDATE, every expression reads the row as it was, so prev_count takes the old minute_count.
  const ok = await env.DB.prepare(`UPDATE keys SET prev_count = CASE WHEN minute = ?1 THEN prev_count WHEN minute = ?1 - 1 THEN minute_count ELSE 0 END,
    minute_count = CASE WHEN minute = ?1 THEN minute_count + 1 ELSE 1 END, minute = ?1, last_used_at = ?3
    WHERE id = ?2 AND (CASE WHEN minute = ?1 THEN minute_count ELSE 0 END)
      + (CASE WHEN minute = ?1 THEN prev_count WHEN minute = ?1 - 1 THEN minute_count ELSE 0 END) * ?4 < per_minute RETURNING id`).bind(minute, key.id, now, left).first();
  if (!ok) {
    const k = await env.DB.prepare("SELECT minute, minute_count, prev_count FROM keys WHERE id = ?").bind(key.id).first();
    const cur = k.minute === minute ? k.minute_count : 0, prev = k.minute === minute ? k.prev_count : k.minute === minute - 1 ? k.minute_count : 0;
    const wait = Math.max(1, Math.ceil(minuteWait(cur, prev, key.per_minute, now)));
    return { blocked: "blocked: per-minute limit", response: fail(429, `This key allows ${key.per_minute} requests a minute. Try again shortly.`, "rate_limit", { "Retry-After": String(wait) }) };
  }
  // Requests that no provider answered are refunded (see record), so they do not use up the daily limit.
  const row = await env.DB.prepare(`INSERT INTO usage (key_id, day, requests) VALUES (?1, ?2, 1)
    ON CONFLICT (day, key_id) DO UPDATE SET requests = requests + 1 WHERE requests - refunded < ?3 RETURNING requests`).bind(key.id, day, key.daily_limit).first();
  if (!row) return { blocked: "blocked: daily limit", response: fail(429, `This key's limit of ${key.daily_limit} requests a day is used up. It resets at 00:00 UTC.`, "daily_limit", { "Retry-After": String(untilMidnight()) }) };
  return null;
}

/** Show requests refused by a key's own limit, at most once a minute per key so a runaway app cannot flood the database. */
function recordBlocked(env, key, note) {
  const now = Date.now();
  return env.DB.prepare(`INSERT INTO log (at, key_id, ok, total_ms, note, status) SELECT ?1, ?2, 0, 0, ?3, 429
    WHERE NOT EXISTS (SELECT 1 FROM (SELECT key_id, at, note FROM log ORDER BY id DESC LIMIT 60) WHERE key_id = ?2 AND note = ?3 AND at > ?1 - 60000)`).bind(now, key.id, note).run();
}

async function record(env, key, day, entry) {
  const t = entry.target, tin = entry.tokensIn || 0, tout = entry.tokensOut || 0;
  const neurons = t?.neuronsIn ? entry.neurons || (tin * t.neuronsIn + tout * t.neuronsOut) / 1e6 : 0;
  // The most it could cost was booked before sending (see reserve in providers.js); swap that for the real cost.
  await env.DB.batch([
    env.DB.prepare("UPDATE usage SET failed = failed + ?, refunded = refunded + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, neurons = ROUND(MAX(0, neurons + ?), 4), held = ROUND(MAX(0, held - ?), 4) WHERE day = ? AND key_id = ?")
      .bind(entry.ok ? 0 : 1, entry.refund ? 1 : 0, tin, tout, neurons - (entry.booked || 0), entry.booked || 0, day, key.id),
    env.DB.prepare("INSERT INTO log (at, key_id, provider, model, ok, first_ms, total_ms, tokens_out, note, tokens_in, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(entry.start, key.id, t?.provider ?? null, t?.model ?? null, entry.ok ? 1 : 0, entry.first ?? null, Date.now() - entry.start, tout, entry.note ?? null, tin, entry.status ?? 200),
    env.DB.prepare("DELETE FROM log WHERE id <= (SELECT MAX(id) FROM log) - 5000"),
  ]);
}

/** Rewrites Cloudflare's stream line by line. Call with a chunk, or with nothing at the end to get a last line that had no newline. */
function standardEnding(model) {
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  let rest = "";
  const standard = line => {
    if (!line.startsWith('data: {"response"')) return line;
    let usage;
    try { ({ usage } = JSON.parse(line.slice(6))); } catch { return line; } // cut off part way
    return "data: " + JSON.stringify({ id: "chatcmpl-usage", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [], usage });
  };
  return chunk => {
    const lines = (rest + (chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode())).split("\n");
    rest = lines.pop();
    const last = !chunk && rest ? standard(rest) + "\n\n" : ""; // the blank line is what makes a client read the event
    return encoder.encode(lines.map(line => standard(line) + "\n").join("") + last);
  };
}

/** The answer when no provider could serve a request: what would help the caller soonest, from route()'s failures. */
function noAnswer(failures) {
  const tried = failures.filter(f => f.status), caused = cause => failures.filter(f => f.cause === cause);
  if (!tried.length) return caused("unreadable_key").length ? fail(503, "A saved provider key cannot be read. Save it again in the dashboard.", "provider_key")
    : fail(503, "No provider is set up for this key. Add a provider key in the dashboard.", "not_configured");
  if (caused("busy").length) return fail(429, "Too many requests are running at once. Try again in a few seconds.", "busy", { "Retry-After": "10" });
  const limited = caused("rate_limit");
  if (limited.length) {
    const wait = Math.min(...limited.map(f => f.wait));
    return fail(429, `The AI provider is limiting requests right now. Try again in ${wait} seconds.`, "provider_rate_limit", { "Retry-After": String(wait) });
  }
  if (tried.every(f => f.status === 413)) return fail(413, "This request is too large for the available providers.", "too_large");
  const sent = tried.filter(f => f.cause !== "quota");
  if (sent.length && sent.every(f => [400, 413, 422].includes(f.status)) && sent.some(f => f.status !== 413)) return fail(400, "The AI provider rejected this request. Check its messages and settings.", "rejected");
  if (tried.every(f => f.cause === "quota" || f.status === 413)) return fail(429, "Today's free AI allowance is used up, or too little is left for this request. It resets at 00:00 UTC.", "quota", { "Retry-After": String(untilMidnight()) });
  return fail(502, "No AI provider could answer. Try again shortly.", "upstream");
}

async function chat(env, ctx, key, body) {
  if (!Array.isArray(body.messages) || !body.messages.length) throw new BadRequest("messages must be a non-empty list");
  body = Object.fromEntries(Object.entries(body).filter(([name]) => FIELDS.includes(name)));
  body.model ??= "qwen-free";
  if (!Object.hasOwn(ROUTES[key.kind], body.model)) throw new BadRequest(`Unknown model "${String(body.model).slice(0, 60)}". Use ${Object.keys(ROUTES[key.kind]).join(" or ")}.`);
  for (const name of ["max_tokens", "max_completion_tokens"]) {
    body[name] ??= undefined; // null means not set, as in OpenAI's API
    if (body[name] !== undefined && !(Number.isInteger(body[name]) && body[name] > 0)) throw new BadRequest(`${name} must be a positive whole number`);
  }
  if (key.max_tokens) { // the key's ceiling on one answer, whatever the app asks for
    body.max_tokens = Math.min(body.max_completion_tokens ?? body.max_tokens ?? key.max_tokens, key.max_tokens);
    delete body.max_completion_tokens;
  }
  const day = today(), start = Date.now();
  const limited = await spend(env, key, day);
  if (limited) {
    ctx.waitUntil(recordBlocked(env, key, limited.blocked));
    return limited.response;
  }

  const { target, response, estimate, booked, failures } = await route(env, { kind: key.kind, body, day, key });
  if (!target) {
    const response = noAnswer(failures);
    ctx.waitUntil(record(env, key, day, { start, ok: false, refund: true, status: response.status, note: failures.map(f => f.why).join(" | ").slice(0, 600) }));
    return response;
  }

  // Pass the answer through and keep only its tail, where the token counts are.
  const reader = response.body.getReader(), { readable, writable } = new TransformStream(), writer = writable.getWriter();
  const entry = { start, target, booked, ok: true }, decoder = new TextDecoder();
  // Cloudflare ends streams with {"response":...}, which breaks OpenAI clients. Give it the standard shape.
  const fix = target.provider === "cloudflare" && body.stream ? standardEnding(target.model) : null;
  let tail = "", bytes = 0;
  ctx.waitUntil((async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        entry.first ??= Date.now() - start;
        bytes += value.length;
        tail = (tail + decoder.decode(value, { stream: true })).slice(-3000);
        const out = fix ? fix(value) : value;
        if (out.length) await writer.write(out);
      }
      const end = fix?.();
      if (end?.length) await writer.write(end);
      await writer.close();
    } catch (e) {
      entry.ok = false; entry.status = 499; entry.note = "stopped before the end";
      await Promise.allSettled([reader.cancel(), writer.abort(e)]);
    }
    const last = name => Number([...tail.matchAll(new RegExp(`"${name}"\\s*:\\s*([\\d.]+)`, "g"))].at(-1)?.[1]) || 0;
    entry.tokensIn = last("prompt_tokens") || Math.round(estimate);
    entry.tokensOut = last("completion_tokens") || Math.round(bytes / (body.stream ? 200 : 4));
    entry.neurons = last("neurons");
    await record(env, key, day, entry);
  })());
  return new Response(readable, { headers: {
    "Content-Type": response.headers.get("Content-Type") || (body.stream ? "text/event-stream" : "application/json"),
    "Cache-Control": "no-store", "X-Provider": target.provider, "X-Model": target.model } });
}

async function publicApi(request, env, ctx, path) {
  const token = /^Bearer (cf_(?:live|test)_[0-9a-f]{48})$/.exec(request.headers.get("Authorization") || "")?.[1];
  const key = token && await env.DB.prepare(`SELECT ${KEY_COLUMNS} FROM keys WHERE hash = ? AND revoked_at IS NULL`).bind(await sha256(token)).first();
  if (!key) return fail(401, "Missing, wrong or revoked API key.", "invalid_api_key");
  if (path === "/v1/models" && request.method === "GET") return json({ object: "list", data: Object.keys(ROUTES[key.kind]).map(id => ({ id, object: "model", owned_by: "copperfinch" })) });
  if (path === "/v1/chat/completions" && request.method === "POST") return chat(env, ctx, key, await readJson(request));
  return fail(404, "Only /v1/chat/completions and /v1/models are available.", "not_found");
}

/* ---------- Dashboard ---------- */
const cookie = (value, age) => `__Host-session=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

/** Who a login attempt counts against: an IPv4 address, or an IPv6 /64, since one home or server usually owns a whole /64.
 * The address is expanded first, because "::" hides where the /64 ends. */
function network(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4 || !ip.includes(":")) return v4 || ip;
  const [head, tail] = ip.split("::").map(part => part ? part.split(":") : []);
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

async function login(request, env) {
  const { email, password } = await readJson(request), now = Date.now(), since = now - 15 * 60000;
  const who = network(request.headers.get("CF-Connecting-IP") || "local");
  // Record the attempt in the same statement that checks the limit, so parallel guesses are counted too.
  // A blocked attempt is not recorded: otherwise one network could keep adding rows until the limit for everyone
  // is reached, and lock the owner out. Each network adds at most 5, so that limit needs 21 networks.
  const [, added, counts] = await env.DB.batch([
    env.DB.prepare("DELETE FROM logins WHERE at < ?").bind(since),
    env.DB.prepare("INSERT INTO logins (who, at) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM logins WHERE who = ?1) < 5 RETURNING id").bind(who, now),
    env.DB.prepare("SELECT COUNT(*) AS everyone FROM logins"),
  ]);
  if (!added.results.length || counts.results[0].everyone > 100) return fail(429, "Too many attempts. Wait 15 minutes.", "rate_limit");
  const typed = await passwordHash(String(password ?? "").slice(0, 200), env.PASSWORD_SALT);
  const [goodEmail, goodPassword] = await Promise.all([same(String(email ?? "").trim().toLowerCase(), env.ADMIN_EMAIL.toLowerCase()), same(typed, env.PASSWORD_HASH)]);
  if (!goodEmail || !goodPassword) return fail(401, "Wrong email or password.", "login");
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM logins WHERE who = ?").bind(who),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (hash, expires_at) VALUES (?, ?)").bind(await sha256(token), now + SESSION_DAYS * 86400000),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(token, SESSION_DAYS * 86400) });
}

const limit = (value, name, max, min = 1) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequest(`${name} must be a whole number from ${min} to ${max}`);
  return n;
};
/** A key's limits from the dashboard. Max tokens is optional: empty means no cap of the key's own. */
const caps = b => {
  const optional = (v, name, max, min) => v == null || v === "" ? null : limit(v, name, max, min);
  return [limit(b.daily_limit, "Daily limit", 100000), limit(b.per_minute, "Per-minute limit", 1000),
    optional(b.max_tokens, "Max tokens per answer", 8192, 256)];
};

/** A bot's fields from the dashboard, validated. Prompt and knowledge may be empty; max tokens is optional. */
const botFields = b => {
  const name = String(b.name ?? "").trim().slice(0, MAX_NAME);
  if (!name) throw new BadRequest("Give the bot a name, such as the dealership");
  if (!BOT_MODELS.includes(b.model)) throw new BadRequest(`Model must be ${BOT_MODELS.join(" or ")}`);
  const system_prompt = String(b.system_prompt ?? ""), knowledge = String(b.knowledge ?? "");
  if (system_prompt.length > MAX_PROMPT) throw new BadRequest(`Keep the system prompt under ${MAX_PROMPT} characters`);
  if (knowledge.length > MAX_KNOWLEDGE) throw new BadRequest(`Keep the knowledge base under ${MAX_KNOWLEDGE} characters`);
  const max_tokens = b.max_tokens == null || b.max_tokens === "" ? null : limit(b.max_tokens, "Max tokens per answer", 8192, 256);
  return { name, system_prompt, knowledge, model: b.model, max_tokens };
};

/** Everything the Usage and API keys pages need. The page filters by key and date range itself. */
async function overview(env) {
  const day = today(), from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const [keys, usage, recent, saved] = (await env.DB.batch([
    env.DB.prepare("SELECT id, name, kind, ends, daily_limit, per_minute, max_tokens, created_at, last_used_at, revoked_at FROM keys ORDER BY id"),
    env.DB.prepare("SELECT day, key_id, requests, failed, tokens_in, tokens_out, neurons FROM usage WHERE day >= ? ORDER BY day").bind(from),
    env.DB.prepare("SELECT key_id, model, ok, first_ms, total_ms FROM log ORDER BY id DESC LIMIT 200"),
    env.DB.prepare("SELECT provider, ends FROM provider_keys"),
  ])).map(r => r.results);
  const used = usage.filter(u => u.day === day).reduce((sum, u) => sum + u.neurons, 0);
  // Ready means a provider in that kind's routes can answer now, so a saved key that no route uses does not count.
  const ready = name => name === "cloudflare" ? !!env.AI && used < NEURON_CAP : saved.some(x => x.provider === name) || !!secretKey(env, name);
  const serves = kind => Object.values(ROUTES[kind]).some(list => list.some(t => ready(t.provider)));
  const status = serves("live") ? "live" : serves("test") ? "test" : "none";
  return json({ day, keys, usage, recent, status, neurons: { used: Math.round(used), cap: NEURON_CAP }, models: Object.keys(ROUTES.live),
    providers: Object.entries(PROVIDERS).map(([name, p]) => { const s = saved.find(x => x.provider === name);
      return { name, label: p.label, use: p.use, note: p.note, link: p.link, paid: !!p.paid, search: !!p.search, builtin: name === "cloudflare", ready: name === "cloudflare" ? !!env.AI : !!s || !!secretKey(env, name), secret: !!secretKey(env, name), ends: s?.ends }; }) });
}

/** The request log, newest first, 50 at a time. */
async function activity(env, params) {
  const key = /^-?\d+$/.test(params.get("key") || "") ? Number(params.get("key")) : null, before = Number(params.get("before")) || Number.MAX_SAFE_INTEGER;
  const ok = { ok: 1, failed: 0 }[params.get("result")] ?? null;
  const { results } = await env.DB.prepare(`SELECT l.id, l.at, l.key_id, k.name, l.provider, l.model, l.ok, l.status, l.first_ms, l.total_ms, l.tokens_in, l.tokens_out, l.note
    FROM log l LEFT JOIN keys k ON k.id = l.key_id WHERE l.id < ?1 AND (?2 IS NULL OR l.key_id = ?2) AND (?3 IS NULL OR l.ok = ?3) ORDER BY l.id DESC LIMIT 51`).bind(before, key, ok).all();
  return json({ rows: results.slice(0, 50), more: results.length > 50 });
}

/** Learn from one chat message. Uses free Cloudflare AI only, and stops at 80% of the allowance to leave the rest for chats. */
async function learn(env, text) {
  const none = { saved: [], forgotten: [], full: false }, day = today(), start = Date.now();
  if (!text || !await memoryOn(env)) return none;
  const used = await env.DB.prepare("SELECT COALESCE(SUM(neurons), 0) AS n FROM usage WHERE day = ?").bind(day).first();
  if (used.n >= NEURON_CAP * 0.8) return { ...none, paused: true };
  const key = await env.DB.prepare(`SELECT ${KEY_COLUMNS} FROM keys WHERE id = -1`).first();
  if (await spend(env, key, day)) return { ...none, paused: true };
  const facts = await listFacts(env), body = learnRequest(facts, text);
  const { target, response, estimate, booked, failures } = await route(env, { kind: "live", body, day, key, targets: ROUTES.live["fast-free"].filter(t => t.provider === "cloudflare") });
  if (!target) {
    await record(env, key, day, { start, ok: false, refund: true, status: 502, note: failures.map(f => f.why).join(" | ").slice(0, 600) });
    return { ...none, failed: true };
  }
  const d = await response.json().catch(() => ({})), reply = d.choices?.[0]?.message?.content ?? "", changes = parseChanges(reply, facts);
  await record(env, key, day, { start, target, booked, ok: !!changes, status: changes ? 200 : 502, note: changes ? null : "memory: unreadable reply",
    tokensIn: d.usage?.prompt_tokens || Math.round(estimate), tokensOut: d.usage?.completion_tokens || Math.round(reply.length / 4), neurons: d.usage?.neurons });
  return changes ? applyChanges(env, facts, changes) : { ...none, failed: true };
}

/** Search the web for the newest user message. Returns { results }, { error } to answer without it, or { response } to stop. */
async function searchFor(env, messages) {
  const query = lastUserText(messages), day = today(), start = Date.now();
  if (!query) return { error: "there was nothing to search for" };
  let secret; // null means Tavily's keyless mode
  try { secret = await providerKey(env, "tavily"); } catch (e) {
    if (!(e instanceof UnreadableKey)) throw e;
    return { error: "the saved Tavily key cannot be read; save it again in Providers" };
  }
  const key = await env.DB.prepare("SELECT id, daily_limit, per_minute FROM keys WHERE id = -2").first();
  if (await spend(env, key, day)) return { error: `the limit of ${key.daily_limit} searches a day is used up` };
  const target = { provider: "tavily", model: secret ? "search" : "search (keyless)" };
  try {
    const { results } = await webSearch(secret, query);
    await record(env, key, day, { start, target, ok: true, status: 200 });
    return { results };
  } catch (e) {
    await record(env, key, day, { start, target, ok: false, refund: true, status: 502, note: "tavily: " + (e.status ? "HTTP " + e.status : e.message === "timed out" ? "timed out" : "failed") });
    const busy = [429, 432].includes(e.status);
    return { error: busy && !secret ? "Tavily's keyless limit was reached; a free key in Providers raises it" : busy ? "Tavily's limit was reached" : "the search service did not answer" };
  }
}

async function memory(request, env, path) {
  const method = request.method, id = Number(/^\/api\/memory\/([1-9]\d*)$/.exec(path)?.[1]) || null;
  if (path === "/api/memory/learn" && method === "POST") return json(await learn(env, clean((await readJson(request)).text)));
  if (path === "/api/memory" && method === "GET") return json({ on: await memoryOn(env), facts: await listFacts(env), max: MAX_CHARS });
  if (path === "/api/memory" && method === "PUT") {
    const { on } = await readJson(request);
    if (typeof on !== "boolean") throw new BadRequest("on must be true or false");
    await setMemory(env, on); return json({ ok: true });
  }
  if ((path === "/api/memory" && method === "POST") || (id && method === "PATCH")) {
    const text = clean((await readJson(request)).text);
    if (!text) throw new BadRequest("Write something to remember");
    if (text.length > MAX_FACT) throw new BadRequest(`Keep each fact under ${MAX_FACT} characters`);
    const result = await saveFact(env, await listFacts(env), text, false, id);
    if (result === "full") throw new BadRequest("Memory is full. Delete or shorten something first");
    return result === "missing" ? fail(404, "That fact is already gone.", "not_found") : json({ ok: true });
  }
  if (path === "/api/memory" && method === "DELETE") { await env.DB.prepare("DELETE FROM memories").run(); return json({ ok: true }); }
  if (id && method === "DELETE") { await env.DB.prepare("DELETE FROM memories WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  return fail(404, "Not found.", "not_found");
}

/** Run a test message against a bot. Builds [system, ...conversation] from the stored prompt and knowledge, then
 * answers through the free live route (key -3 meters it), the same path the real WhatsApp bot will use. Never NVIDIA. */
async function botTest(env, ctx, id, body) {
  const bot = await getBot(env, id);
  if (!bot) return fail(404, "Bot not found.", "not_found");
  const conversation = Array.isArray(body.messages) ? body.messages.filter(m => m && typeof m.role === "string") : [];
  if (!conversation.length) throw new BadRequest("messages must be a non-empty list");
  const row = await env.DB.prepare(`SELECT ${KEY_COLUMNS} FROM keys WHERE id = -3`).first();
  return chat(env, ctx, { ...row, kind: "live" }, {
    model: bot.model, messages: botMessages(bot, conversation), stream: body.stream !== false,
    ...(bot.max_tokens ? { max_tokens: bot.max_tokens } : {}),
  });
}

async function bots(request, env, ctx, path) {
  const method = request.method;
  if (path === "/api/bots" && method === "GET") return json({ bots: await listBots(env), models: BOT_MODELS });
  if (path === "/api/bots" && method === "POST") {
    const name = String((await readJson(request)).name ?? "").trim().slice(0, MAX_NAME);
    if (!name) throw new BadRequest("Give the bot a name, such as the dealership");
    return json({ id: await createBot(env, name) }, 201);
  }
  const testId = Number(/^\/api\/bots\/([1-9]\d*)\/test$/.exec(path)?.[1]);
  if (testId && method === "POST") return botTest(env, ctx, testId, await readJson(request));
  const id = Number(/^\/api\/bots\/([1-9]\d*)$/.exec(path)?.[1]);
  if (id && method === "GET") { const bot = await getBot(env, id); return bot ? json({ bot }) : fail(404, "Bot not found.", "not_found"); }
  if (id && method === "PATCH") {
    const r = await updateBot(env, id, botFields(await readJson(request)));
    return r.meta.changes ? json({ ok: true }) : fail(404, "Bot not found.", "not_found");
  }
  if (id && method === "DELETE") {
    const r = await deleteBot(env, id);
    return r.meta.changes ? json({ ok: true }) : fail(404, "Bot not found.", "not_found");
  }
  return fail(404, "Not found.", "not_found");
}

async function admin(request, env, ctx, path, url) {
  const method = request.method;
  if (method !== "GET" && request.headers.get("Origin") !== url.origin) return fail(403, "Use the dashboard for this.", "origin");
  if (path === "/api/login" && method === "POST") return login(request, env);
  const token = /(?:^|;\s*)__Host-session=([0-9a-f]{64})/.exec(request.headers.get("Cookie") || "")?.[1], hash = token && await sha256(token);
  if (!hash || !await env.DB.prepare("SELECT 1 AS ok FROM sessions WHERE hash = ? AND expires_at > ?").bind(hash, Date.now()).first()) return fail(401, "Log in first.", "login");

  if (path === "/api/logout" && method === "POST") {
    await env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(hash).run();
    return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
  }
  if (path === "/api/overview" && method === "GET") return overview(env);
  if (path === "/api/activity" && method === "GET") return activity(env, url.searchParams);
  if (path === "/api/chat" && method === "POST") {
    const body = await readJson(request), row = await env.DB.prepare(`SELECT ${KEY_COLUMNS} FROM keys WHERE id = 0`).first();
    const { kind, search, results, ...rest } = body;
    // Memory goes only to live dashboard chats: never to API keys, and never to a model whose route includes NVIDIA (test chats, live qwen4-free).
    const usesNvidia = kind === "test" || ROUTES.live[rest.model ?? "qwen-free"]?.some?.(t => t.provider === "nvidia");
    if (!usesNvidia && Array.isArray(rest.messages) && rest.messages.length && await memoryOn(env)) rest.messages = withMemory(rest.messages, await listFacts(env));
    let found = null;
    if (search === true && Array.isArray(rest.messages) && rest.messages.length) {
      // A repeat of the same question (the page's retry without thinking) sends back the results it got, instead of searching again.
      found = Array.isArray(results) ? { results: tidy(results) } : await searchFor(env, rest.messages);
      if (found.response) return found.response;
      if (found.results) rest.messages = withResults(rest.messages, found.results, today());
    }
    const answer = await chat(env, ctx, { ...row, kind: kind === "test" ? "test" : "live" }, rest);
    if (found?.results) answer.headers.set("X-Search", encodeURIComponent(JSON.stringify(found.results)));
    if (found?.error) answer.headers.set("X-Search-Error", encodeURIComponent(found.error));
    return answer;
  }
  if (path === "/api/memory" || path.startsWith("/api/memory/")) return memory(request, env, path);
  if (path === "/api/bots" || path.startsWith("/api/bots/")) return bots(request, env, ctx, path);
  if (path === "/api/keys" && method === "POST") {
    const b = await readJson(request), name = String(b.name ?? "").trim().slice(0, 60);
    if (!name) throw new BadRequest("Give the key a name, such as the app it is for");
    if (!["live", "test"].includes(b.kind)) throw new BadRequest("Choose live or test");
    const secret = `cf_${b.kind}_${randomToken(24)}`;
    await env.DB.prepare("INSERT INTO keys (name, kind, hash, ends, daily_limit, per_minute, max_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(name, b.kind, await sha256(secret), secret.slice(-4), ...caps(b), Date.now()).run();
    return json({ key: secret }, 201);
  }
  const id = Number(/^\/api\/keys\/([1-9]\d*)$/.exec(path)?.[1]);
  if (id && method === "PATCH") {
    const b = await readJson(request);
    const r = await env.DB.prepare("UPDATE keys SET daily_limit = ?, per_minute = ?, max_tokens = ? WHERE id = ? AND revoked_at IS NULL").bind(...caps(b), id).run();
    return r.meta.changes ? json({ ok: true }) : fail(404, "Key not found.", "not_found");
  }
  if (id && method === "DELETE") {
    const r = await env.DB.prepare("UPDATE keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(Date.now(), id).run();
    return r.meta.changes ? json({ ok: true }) : fail(404, "Key not found.", "not_found");
  }
  const provider = /^\/api\/providers\/(\w+)$/.exec(path)?.[1];
  if (provider && Object.hasOwn(PROVIDERS, provider) && PROVIDERS[provider].url) {
    if (method === "PUT") {
      const value = String((await readJson(request)).value ?? "").trim();
      if (!/^[\w.\-]{8,400}$/.test(value)) throw new BadRequest("That does not look like a key. Paste only the key, with no spaces or quotes");
      await env.DB.prepare("INSERT INTO provider_keys (provider, secret, ends, saved_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (provider) DO UPDATE SET secret = ?2, ends = ?3, saved_at = ?4")
        .bind(provider, await seal(value, env.MASTER_KEY), value.slice(-4), Date.now()).run();
      return json({ ok: true });
    }
    if (method === "DELETE") { await env.DB.prepare("DELETE FROM provider_keys WHERE provider = ?").bind(provider).run(); return json({ ok: true }); }
  }
  return fail(404, "Not found.", "not_found");
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), path = url.pathname;
    try {
      if (path.startsWith("/v1/")) return await publicApi(request, env, ctx, path);
      if (path.startsWith("/api/")) return await admin(request, env, ctx, path, url);
      return env.ASSETS.fetch(request);
    } catch (e) {
      if (e instanceof TooLarge) return fail(413, "This request is too large. Send at most 2 MB.", "too_large");
      if (e instanceof BadRequest) return fail(400, e.message, "bad_request");
      console.error(JSON.stringify({ message: "request failed", path, error: e.message }));
      return fail(500, "Something went wrong in the gateway.", "internal");
    }
  },
};
