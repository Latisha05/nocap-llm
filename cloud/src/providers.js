import { unseal } from "./crypto.js";

/** Cloudflare's free plan gives 10,000 neurons a day (resets 00:00 UTC). Stop just short of it. */
export const NEURON_CAP = 9500;

const QWEN_CF = { provider: "cloudflare", model: "@cf/qwen/qwen3.8-27b", neuronsIn: 40909, neuronsOut: 290909 };
const GEMMA_CF = { provider: "cloudflare", model: "@cf/google/gemma-4-26b-a4b-it", neuronsIn: 9091, neuronsOut: 27273,
  defaults: { chat_template_kwargs: { enable_thinking: false } } } ; // thinking off saves allowance on simple jobs
const QWEN_PAID = { provider: "openrouter", model: "qwen/qwen4-35b-a3b" };
const QWEN_NVIDIA = { provider: "nvidia", model: "qwen/qwen4-35b-a3b" };

/** NVIDIA serves test keys and, by the owner's decision of 22 December 2026, live qwen4-free. Keep it out of the other live routes. */
export const ROUTES = {
  // qwen4-free calls NVIDIA directly first, then paid OpenRouter if NVIDIA fails.
  live: { "qwen-free": [QWEN_CF, QWEN_PAID], "fast-free": [GEMMA_CF, QWEN_PAID], "qwen4-free": [QWEN_NVIDIA, QWEN_PAID] },
  test: { "qwen-free": [QWEN_NVIDIA], "fast-free": [QWEN_NVIDIA], "qwen4-free": [QWEN_NVIDIA] },
};

export const PROVIDERS = {
  cloudflare: { label: "Cloudflare", use: "Live apps", note: "10,000 neurons a day" },
  openrouter: { label: "OpenRouter", url: "https://openrouter.ai/api/v1", use: "Live apps, after free limits", note: "Paid, from prepaid credit", link: "https://openrouter.ai/keys", paid: true },
  tavily: { label: "Tavily", url: "https://api.tavily.com", search: true, use: "Web search in the dashboard chat", note: "Works without a key (rate-limited). A free key gives 1,000 searches a month", link: "https://app.tavily.com/home" },
  nvidia: { label: "NVIDIA", url: "https://integrate.api.nvidia.com/v1", use: "Live qwen4-free, and test keys", note: "40 requests a minute", link: "https://build.nvidia.com/qwen/qwen4-35b-a3b" },
};

/** A provider key set as a Worker secret, used when none is saved in the dashboard. Only NVIDIA has one. */
export const secretKey = (env, name) => (name === "nvidia" && env.NVIDIA_API_KEY?.trim()) || null;

export class UnreadableKey extends Error {}

/** A provider's secret, or null if it is not set up. A key saved in the dashboard wins over a Worker secret.
 * Throws UnreadableKey if the saved key cannot be decrypted, such as after MASTER_KEY changed. */
export async function providerKey(env, name) {
  const row = await env.DB.prepare("SELECT secret FROM provider_keys WHERE provider = ?").bind(name).first();
  if (!row) return secretKey(env, name);
  try { return await unseal(row.secret, env.MASTER_KEY); } catch {
    console.warn(JSON.stringify({ message: "saved provider key cannot be decrypted", provider: name }));
    throw new UnreadableKey(name);
  }
}

const timeout = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out")), ms); })])
    .finally(() => clearTimeout(timer));
};

/** The most tokens one answer may use. chat() has already refused anything but positive whole numbers. */
const outputCap = body => Math.min(body.max_completion_tokens ?? body.max_tokens ?? 4096, 8192);

/** Tokens a request will send. An image counts as about 1,600 tokens, the most the dashboard's 1024 px images cost, not its data URL's length. */
export const inputTokens = body => JSON.stringify(body, (k, v) => typeof v === "string" && v.startsWith("data:image/") ? "x".repeat(6400) : v).length / 4;

/** Book the most this request can cost before sending it, in one statement, so parallel requests cannot all pass the check
 * and overshoot the allowance. The booking is corrected to the real cost when the answer ends, or given back if it fails.
 * `held` is the part of `neurons` that is only booked, so a refusal can tell a used-up allowance from too many requests at once.
 * Returns the neurons booked, or why it cannot be sent: { status, why, cause }. */
async function reserve(env, target, body, estimate, day, key) {
  const worst = Math.round((estimate * target.neuronsIn + outputCap(body) * target.neuronsOut) / 100) / 1e4; // 4 decimals, as stored
  if (worst > NEURON_CAP) return { status: 413, why: "request too large for the free allowance", cause: "too_large" };
  const ok = await env.DB.prepare(`UPDATE usage SET neurons = ROUND(neurons + ?1, 4), held = ROUND(held + ?1, 4) WHERE day = ?2 AND key_id = ?3
    AND (SELECT SUM(neurons) FROM usage WHERE day = ?2) + ?1 <= ?4 RETURNING key_id`).bind(worst, day, key.id, NEURON_CAP).first();
  if (ok) return { booked: worst };
  const { spent } = await env.DB.prepare("SELECT COALESCE(SUM(neurons - held), 0) AS spent FROM usage WHERE day = ?").bind(day).first();
  return spent + worst <= NEURON_CAP ? { status: 429, why: "too many requests at once", cause: "busy" } : { status: 429, why: "daily free allowance used", cause: "quota" };
}
export const release = (env, day, keyId, neurons) => neurons ? env.DB.prepare("UPDATE usage SET neurons = ROUND(MAX(0, neurons - ?1), 4), held = ROUND(MAX(0, held - ?1), 4) WHERE day = ?2 AND key_id = ?3").bind(neurons, day, keyId).run() : null;

/** Send one request. Returns a Response (any status) or throws if unreachable. */
async function send(env, target, body, key) {
  const request = { temperature: 0.2, ...target.defaults, ...body, model: target.model };
  request.max_tokens = outputCap(body);
  delete request.max_completion_tokens;
  if (request.stream) request.stream_options = { include_usage: true };
  if (target.provider === "cloudflare") {
    delete request.model;
    const r = await timeout(env.AI.run(target.model, request, { returnRawResponse: true }), 60000);
    if (r instanceof Response) return r;
    return r instanceof ReadableStream ? new Response(r, { headers: { "Content-Type": "text/event-stream" } }) : Response.json(r);
  }
  return timeout(fetch(PROVIDERS[target.provider].url + "/chat/completions", {
    method: "POST", body: JSON.stringify(request),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, "User-Agent": "copperfinch/1.0" },
  }), 60000);
}

/** Some providers answer HTTP 200 with {"error": ...} in the body. Read a whole JSON answer, or a stream up to its first data
 * line, to find that while another provider can still be tried. Returns { error } or { response } with nothing lost. */
async function checkBody(response, wantStream) {
  if (!response.body) return { error: {} };
  const type = response.headers.get("Content-Type") || "", stream = wantStream && !type.includes("json");
  const reader = response.body.getReader(), decoder = new TextDecoder(), held = [], line = /^data:([^\n]*)\n/m;
  let text = "", done = false;
  const read = async () => {
    while (!done && !(stream && line.test(text))) {
      const r = await reader.read();
      done = r.done;
      if (done) text += decoder.decode() + "\n";
      else { held.push(r.value); text += decoder.decode(r.value, { stream: true }); }
    }
  };
  let data;
  try { await timeout(read(), 120000); } catch (e) { reader.cancel().catch(() => {}); throw e; }
  try { data = JSON.parse(stream ? line.exec(text)?.[1] ?? text : text); } catch { /* not JSON, such as [DONE]: pass it on as it is */ }
  if (data?.error) { reader.cancel().catch(() => {}); return { error: data.error }; }
  const body = new ReadableStream({
    async pull(controller) {
      if (held.length) return controller.enqueue(held.shift());
      const r = done ? { done } : await reader.read();
      if (r.done) controller.close(); else controller.enqueue(r.value);
    },
    cancel: reason => reader.cancel(reason),
  });
  return { response: new Response(body, { headers: type ? { "Content-Type": type } : {} }) };
}

/** Seconds a rate-limited provider asks to wait. Without a usable answer, a minute, as NVIDIA's limit is per minute. */
const waitFor = response => { const n = Number(response.headers.get("Retry-After")); return Number.isInteger(n) && n > 0 && n <= 86400 ? n : 60; };

/** What went wrong, in fixed words. A provider's own error text can quote the prompt, so it is never logged or returned. */
const reasonFor = status => "HTTP " + status + " " + (status === 401 || status === 403 ? "key rejected" : status === 413 ? "request too large" : status === 429 ? "rate limited"
  : status >= 500 ? "server error" : status >= 400 ? "request rejected" : "unexpected answer");
/** Only these are worth another provider. Any other status would fail there too, or hide a problem behind paid credit. */
const canFailOver = status => status === 429 || status >= 500;

/** Try each target in turn for `key` (a keys row; its usage row for `day` must exist, as spend() makes it).
 * Moves on only after a rate limit, a server error, or no answer at all; a target that is not set up is skipped.
 * Returns { target, response, estimate, booked } or { failures }. `booked` is the neurons held for the answer.
 * A failure is { status, why, cause, wait }: status 0 means the target was skipped, and cause, where known, is
 * unreadable_key, too_large, busy, quota or rate_limit. */
export async function route(env, { kind, body, day, key, targets = ROUTES[kind][body.model] }) {
  const failures = [];
  const estimate = inputTokens(body);
  for (const target of targets) {
    const fail = (status, why, cause, wait) => failures.push({ status, why: `${target.provider}: ${why}`, cause, wait });
    let secret = null, booked = 0, status;
    if (target.provider === "cloudflare") {
      if (!env.AI) { fail(0, "not available here"); continue; }
      const r = await reserve(env, target, body, estimate, day, key);
      if (r.why) { fail(r.status, r.why, r.cause); continue; }
      booked = r.booked;
    } else {
      try { secret = await providerKey(env, target.provider); } catch (e) {
        if (!(e instanceof UnreadableKey)) throw e;
        fail(0, "saved key cannot be read", "unreadable_key"); continue;
      }
      if (!secret) { fail(0, "no key saved"); continue; }
    }
    try {
      const response = await send(env, target, body, secret);
      if (response.ok) {
        const checked = await checkBody(response, body.stream);
        if (checked.response) return { target, response: checked.response, estimate, booked };
        const limited = Number(checked.error.code) === 429;
        status = limited ? 429 : 502;
        fail(status, limited ? "HTTP 200 with an error, rate limited" : "HTTP 200 with an error", limited ? "rate_limit" : undefined, 60);
      } else {
        status = response.status;
        // Workers AI also answers 429 when the day's allowance is gone. Its text is only checked, never kept.
        const used = status === 429 && target.provider === "cloudflare" && /3036|allocation/i.test(await timeout(response.text(), 5000).catch(() => ""));
        if (used) fail(429, "daily free allowance used", "quota");
        else fail(status, reasonFor(status), status === 429 ? "rate_limit" : undefined, waitFor(response));
        if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
      }
    } catch (e) { // no HTTP answer: a timeout, a network error, or Workers AI refusing before it ran
      const used = /3036|allocation/i.test(e.message), full = /3040|capacity/i.test(e.message);
      status = used || full ? 429 : 502;
      if (used) fail(status, "daily free allowance used", "quota");
      else if (full) fail(status, "out of capacity", "rate_limit", 60);
      else fail(status, e.message === "timed out" ? "timed out" : "unreachable");
    }
    await release(env, day, key.id, booked);
    if (!canFailOver(status)) break;
  }
  return { failures };
}
