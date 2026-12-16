const $ = id => document.getElementById(id);
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const STRICT = "Accuracy matters more than being helpful. If you are not sure something exists or is true, say so plainly instead of guessing. Point out false premises. Never invent names, numbers, quotes, sources, functions, flags or links.";
// Only without web search: with it on, the search results are live information, and saying otherwise confuses the model.
const OFFLINE = " You have no live internet access, so say when a question needs current information.";

/* Small Markdown renderer. Builds DOM nodes from text, so model output can never inject HTML. */
function inline(parent, text) {
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*([^*\s][^*]*)\*/g; let at = 0, m;
  while ((m = re.exec(text))) {
    parent.append(text.slice(at, m.index)); at = re.lastIndex;
    if (m[1]) parent.append(el("code", "", m[1])); else if (m[2]) { const b = el("strong"); inline(b, m[2]); parent.append(b); }
    else if (m[3]) { const a = el("a", "", m[3]); a.href = m[4]; a.target = "_blank"; a.rel = "noopener noreferrer"; parent.append(a); }
    else parent.append(el("em", "", m[5]));
  }
  parent.append(text.slice(at)); return parent;
}
async function copy(button, text) { const old = button.textContent; try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; } catch { button.textContent = "Copy failed"; } setTimeout(() => button.textContent = old, 1400); }
function markdown(target, src, shift = 1) {
  target.replaceChildren(); const L = src.replace(/\r/g, "").split("\n"); let i = 0;
  const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  const special = l => /^\s*(```|#{1,6} |[-*] |\d+[.)] |\|)/.test(l);
  while (i < L.length) {
    const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if (/^\s*```/.test(l)) {
      const code = []; i++; while (i < L.length && !/^\s*```/.test(L[i])) code.push(L[i++]); i++;
      const box = el("div", "codebox"), pre = el("pre"), b = el("button", "", "Copy"); b.type = "button"; b.onclick = () => copy(b, code.join("\n"));
      pre.append(el("code", "", code.join("\n"))); box.append(pre, b); target.append(box);
    } else if ((m = l.match(/^(#{1,6}) (.*)/))) { target.append(inline(el("h" + Math.min(m[1].length + shift, 3)), m[2])); i++; }
    else if (/^\s*\|/.test(l) && /^\s*\|[\s:|-]+$/.test(L[i + 1] || "")) {
      const wrap = el("div", "scroll"), t = el("table"), row = (c, tag) => { const r = el("tr"); c.forEach(x => r.append(inline(el(tag), x))); return r; };
      const head = el("thead"), body = el("tbody"); head.append(row(cells(l), "th")); i += 2;
      while (i < L.length && /^\s*\|/.test(L[i])) body.append(row(cells(L[i++]), "td")); t.append(head, body); wrap.append(t); target.append(wrap);
    } else if ((m = l.match(/^\s*([-*]|\d+[.)]) /))) {
      const list = el(/\d/.test(m[1]) ? "ol" : "ul"); if (list.tagName === "OL") list.start = parseInt(m[1]);
      while (i < L.length && (m = L[i].match(/^\s*(?:[-*]|\d+[.)]) (.*)/))) { list.append(inline(el("li"), m[1])); i++; } target.append(list);
    } else { const p = [l]; i++; while (i < L.length && L[i].trim() && !special(L[i])) p.push(L[i++]); target.append(inline(el("p"), p.join(" "))); }
  }
}

class LoggedOut extends Error {}
async function api(path, method = "GET", body) {
  let r; try { r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) }); } catch { throw new Error("Cannot reach the gateway. Check your internet connection."); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && path !== "/api/login") { showLogin(); throw new LoggedOut("Log in again."); } throw new Error(d.error?.message || "Error " + r.status); }
  return d;
}

/* Login */
function showLogin() { if ($("dialog").open) $("dialog").close(); $("app").hidden = true; $("login").hidden = false; $("loginform").reset(); $("email").focus(); }
function showApp() { $("login").hidden = true; $("app").hidden = false; $("loginform").reset(); $("loginerror").textContent = ""; draw(); const h = location.hash.slice(1); show(tabs.some(t => t.dataset.tab === h) ? h : "usage"); }
$("loginform").onsubmit = async e => {
  e.preventDefault(); $("loginerror").textContent = ""; const b = e.target.querySelector("button"); b.disabled = true;
  try { await api("/api/login", "POST", { email: $("email").value, password: $("password").value }); last = await api("/api/overview"); showApp(); } catch (x) { $("loginerror").textContent = x.message; $("password").value = ""; }
  b.disabled = false;
};
$("logout").onclick = async () => { try { await api("/api/logout", "POST", {}); } catch { } newChat(); showLogin(); };

/* Navigation */
const tabs = [...document.querySelectorAll("nav button")], base = location.origin + "/v1";
function show(name) {
  tabs.forEach(t => { const on = t.dataset.tab === name; t.setAttribute("aria-selected", on); t.tabIndex = on ? 0 : -1; $(t.dataset.tab).hidden = !on; });
  $("panels").scrollTop = 0; history.replaceState(null, "", "#" + name);
  if (name === "chat") { fit(); $("text").focus(); } if (name === "activity") loadLog(); if (name === "memory") loadMemory(); if (name === "bots") loadBots();
}
tabs.forEach((t, i) => {
  t.onclick = () => { show(t.dataset.tab); refresh(); };
  t.onkeydown = e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); const n = tabs[(i + d + tabs.length) % tabs.length]; n.click(); n.focus(); } };
});

/* Custom controls */
$("night").checked = document.documentElement.dataset.theme === "night";
$("night").onchange = e => { const t = e.target.checked ? "night" : "day"; document.documentElement.dataset.theme = t; localStorage.theme = t; };
function segment(id, options, value) { // radio buttons drawn as one control; reads like a select: .value and .onpick
  const box = $(id), radios = options.map(([label, v]) => { const l = el("label"), i = Object.assign(el("input"), { type: "radio", name: id, value: v, checked: v === value }); l.append(i, el("span", "", label)); i.onchange = () => box.onpick?.(); box.append(l); return i; });
  Object.defineProperty(box, "value", { get: () => radios.find(r => r.checked).value, set: v => { radios.find(r => r.value === String(v)).checked = true; } });
}
segment("u-days", [["Today", "1"], ["7 days", "7"], ["14 days", "14"], ["30 days", "30"]], "14");
segment("a-result", [["All", ""], ["Answered", "ok"], ["Failed", "failed"]], "");
segment("c-kind", [["Live", "live"], ["Test", "test"]], "live");
function stepper(i) { const box = el("div", "stepper"), side = (text, label, go) => { const b = el("button", "", text); b.type = "button"; b.tabIndex = -1; b.setAttribute("aria-label", label); b.onclick = () => { go(); i.focus(); }; return b; }; i.step = 1; box.append(side("\u2212", "Less", () => i.stepDown()), i, side("+", "More", () => i.stepUp())); return box; }
let toastTimer; function toast(text) { const t = $("toast"); t.textContent = text; if (t.matches(":popover-open")) t.hidePopover(); t.showPopover(); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidePopover(), 2200); }
function tip(target, title, lines) {
  target.onpointermove = e => { const t = $("tip"); t.replaceChildren(el("b", "", title), ...lines.map(([k, v, c]) => { const d = el("div"); d.append(el("span", "muted", k), el("span", c || "", v)); return d; })); t.hidden = false; const r = t.getBoundingClientRect(); t.style.left = Math.min(e.clientX + 14, innerWidth - r.width - 8) + "px"; t.style.top = Math.max(8, e.clientY - r.height - 10) + "px"; };
  target.onpointerleave = () => { $("tip").hidden = true; };
}

/* One dialog for every form */
let onOk = null;
function dialog(title, ok, body, action) { $("d-title").textContent = title; $("d-ok").textContent = ok; $("d-cancel").hidden = false; $("d-error").textContent = ""; $("d-body").replaceChildren(...body); onOk = action; if (!$("dialog").open) $("dialog").showModal(); }
function field(label, input, half) { const d = el("div", half ? "half" : ""), l = el("label", "", label); input.id = "f-" + label.toLowerCase().replace(/\W+/g, "-"); l.htmlFor = input.id; d.append(l, input.type === "number" ? stepper(input) : input); return d; }
function input(type, value, extra = {}) { const i = Object.assign(el("input"), { type, required: true, autocomplete: "off" }, extra); i.value = value ?? ""; return i; }
$("d-form").onsubmit = async e => { e.preventDefault(); $("d-error").textContent = ""; $("d-ok").disabled = true; try { await onOk(); } catch (x) { $("d-error").textContent = x.message; } $("d-ok").disabled = false; };
$("d-cancel").onclick = () => $("dialog").close();
$("dialog").onclose = () => { $("d-body").replaceChildren(); onOk = null; };
const done = async text => { $("dialog").close(); toast(text); await refresh(); };

/* Data */
let last = null;
const secs = v => v == null ? "" : (v / 1000).toFixed(v < 9950 ? 1 : 0) + " s", num = n => n.toLocaleString(), short = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "K" : num(n);
const sum = (rows, f) => rows.reduce((a, r) => a + (r[f] || 0), 0), median = list => { const s = list.filter(x => x != null).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const model = m => (m || "").split("/").pop(), dayBack = n => new Date(Date.parse(last.day) - n * 864e5).toISOString().slice(0, 10);
function ago(at) { if (!at) return "Never"; const m = Math.floor((Date.now() - at) / 60000); return m < 1 ? "Just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.floor(m / 60) + " h ago" : Math.floor(m / 1440) + " d ago"; }
function cells(...list) { const r = el("tr"); list.forEach(([content, cls]) => { const c = el("td", cls); c.append(...[].concat(content ?? "")); r.append(c); }); return r; }
function empty(text, span) { const r = el("tr"), c = el("td", "empty", text); c.colSpan = span; r.append(c); return r; }
function button(text, run, cls = "slim") { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; }
function svgEl(tag, attrs, text) { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }
function fill(body, rows) { // keep keyboard focus when a table redraws
  const at = [...body.querySelectorAll("button")].indexOf(document.activeElement); body.replaceChildren(...rows); if (at >= 0) body.querySelectorAll("button")[at]?.focus();
}
async function refresh() {
  try { last = await api("/api/overview"); } catch (e) { if (!(e instanceof LoggedOut)) { $("state").className = "state bad"; $("state").textContent = "Offline"; } return; }
  draw();
}
function draw() {
  for (const id of ["u-key", "a-key"]) { const s = $(id), was = s.value, used = new Set(last.usage.map(u => u.key_id));
    s.replaceChildren(new Option("All keys", ""), ...last.keys.filter(k => !k.revoked_at || used.has(k.id)).map(k => new Option(k.name + (k.revoked_at ? " (revoked)" : ""), k.id))); s.value = was; if (s.selectedIndex < 0) s.value = ""; }
  if (!$("c-model").options.length) last.models.forEach(m => $("c-model").append(new Option(m, m)));
  // Test chats go only to NVIDIA, so offer Test only when its key is saved.
  const testReady = last.providers.find(p => p.name === "nvidia")?.ready, test = $("c-kind").querySelector('input[value="test"]');
  test.disabled = !testReady; test.parentElement.title = testReady ? "" : "Save an NVIDIA key in Providers to use Test";
  if (!testReady && $("c-kind").value === "test") $("c-kind").value = "live";
  drawStatus(); drawUsage(); drawKeys(); drawProviders();
}
function drawStatus() {
  const n = last.neurons, s = last.status; // worked out by the gateway from the routes it really uses
  $("state").className = "state " + ({ live: "good", test: "warn" }[s] || "bad"); $("state").textContent = { live: "Ready", test: "Test keys only" }[s] || "No provider";
  const pct = Math.min(100, Math.round(n.used / n.cap * 100)), level = pct >= 100 ? "bad" : pct >= 80 ? "warn" : "", left = 1440 - Math.floor(Date.now() / 60000) % 1440;
  $("q-pct").textContent = pct + "% used"; $("q-pct").className = level; $("q-bar").value = pct; $("q-bar").className = level; $("q-reset").textContent = `Resets in ${Math.floor(left / 60)} h ${left % 60} min`;
}

/* Usage */
$("u-key").onchange = $("u-days").onpick = () => drawUsage();
function drawUsage() {
  const key = $("u-key").value, from = dayBack($("u-days").value - 1), inRange = last.usage.filter(u => u.day >= from), rows = inRange.filter(u => !key || u.key_id === +key), recent = last.recent.filter(r => !key || r.key_id === +key);
  const req = sum(rows, "requests"), failed = sum(rows, "failed"), typical = median(recent.filter(r => r.ok).map(r => r.total_ms));
  $("s-req").textContent = short(req); $("s-ok").textContent = req ? Math.round((req - failed) / req * 100) + "%" : "-"; $("s-fail").textContent = short(failed); $("s-fail").className = failed ? "bad" : "";
  $("s-in").textContent = short(sum(rows, "tokens_in")); $("s-out").textContent = short(sum(rows, "tokens_out")); $("s-ms").textContent = secs(typical) || "-";
  drawChart(rows);
  const by = last.keys.map(k => ({ k, u: inRange.filter(u => u.key_id === k.id) })).filter(x => x.u.length && (!key || x.k.id === +key)).sort((a, b) => sum(b.u, "requests") - sum(a.u, "requests")), all = sum(inRange, "neurons");
  fill($("bykey"), by.length ? by.map(({ k, u }) => cells([button(k.name, () => openActivity(k.id), "link")], [num(sum(u, "requests")), "num"], [num(sum(u, "failed")), "num" + (sum(u, "failed") ? " bad" : "")], [short(sum(u, "tokens_in") + sum(u, "tokens_out")), "num"], [all ? Math.round(sum(u, "neurons") / all * 100) + "%" : "0%", "num"])) : [empty("No requests in this period", 5)]);
  const models = [...new Set(recent.filter(r => r.model).map(r => r.model))].map(m => ({ m, r: recent.filter(x => x.model === m) })).sort((a, b) => b.r.length - a.r.length);
  $("bymodel").replaceChildren(...(models.length ? models.map(({ m, r }) => cells([model(m)], [num(r.length), "num"], [secs(median(r.map(x => x.first_ms))), "num"], [secs(median(r.map(x => x.total_ms))), "num"])) : [empty("No answers yet", 4)]));
}
let chartRows = [];
function drawChart(rows = chartRows) {
  chartRows = rows; const w = $("chart").clientWidth, H = 190, floor = H - 25; if (!w || !last) return;
  const count = Math.max(7, +$("u-days").value), days = [...Array(count)].map((_, i) => { const d = dayBack(count - 1 - i), r = rows.filter(u => u.day === d); return { d, n: sum(r, "requests"), bad: sum(r, "failed") }; });
  const max = Math.max(1, ...days.map(x => x.n)), step = w / count, bw = Math.min(64, step * .62), every = Math.ceil(52 / step), svg = svgEl("svg", { width: w, height: H });
  svg.append(svgEl("line", { class: "base", x1: 0, x2: w, y1: floor + .5, y2: floor + .5 }));
  days.forEach((x, i) => {
    const mid = step * (i + .5), h = x.n ? Math.max(3, x.n / max * (floor - 22)) : 0, hb = x.bad ? Math.max(2, h * x.bad / x.n) : 0, label = new Date(x.d).toLocaleDateString([], { day: "numeric", month: "short", timeZone: "UTC" });
    if (x.n) { const g = svgEl("g", {}); tip(g, label, [["Answered", num(x.n - x.bad)], ["Failed", num(x.bad), x.bad ? "bad" : ""]]); g.append(svgEl("rect", { class: "v-hit", x: mid - step / 2, y: 0, width: step, height: floor }), svgEl("rect", { class: "v-ok", x: mid - bw / 2, y: floor - h, width: bw, height: h - hb }), svgEl("rect", { class: "v-bad", x: mid - bw / 2, y: floor - hb, width: bw, height: hb })); svg.append(g);
      if (step > 26) svg.append(svgEl("text", { x: mid, y: floor - h - 6, "text-anchor": "middle" }, short(x.n))); }
    if ((count - 1 - i) % every === 0) svg.append(svgEl("text", { x: Math.min(mid, w - 20), y: H - 5, "text-anchor": "middle" }, label));
  });
  $("chart").replaceChildren(svg); $("chart").setAttribute("aria-label", "Requests per day: " + days.map(x => `${x.d}: ${x.n}, ${x.bad} failed`).join("; "));
}
new ResizeObserver(() => drawChart()).observe($("chart"));

/* Activity */
let log = [], logCall = 0;
function reason(r) {
  if (r.ok) return "Answered"; const n = r.note || ""; if (/^blocked: daily/.test(n)) return "Blocked: key's daily limit"; if (/^blocked: per-minute/.test(n)) return "Blocked: key's per-minute limit"; if (/stopped before/.test(n)) return "Connection closed early";
  const parts = n.split(" | ").filter(x => !/no key saved$/.test(x)).map(x => { const [who, ...rest] = x.split(": "), why = rest.join(": "), p = last.providers.find(y => y.name === who)?.label || who;
    return p + (/allowance used|3036|allocation/.test(why) ? " allowance used up" : /HTTP 40[13]/.test(why) ? " rejected its key" : /cannot be read/.test(why) ? " saved key cannot be read" : /at once/.test(why) ? ": too many requests at once" : /HTTP 429|rate limited|capacity/i.test(why) ? " limit reached" : /too large/.test(why) ? ": request too large" : /timed out/.test(why) ? " timed out" : /HTTP (400|422)/.test(why) ? " rejected the request" : " failed"); });
  return parts.join(", ") || "No provider key saved";
}
function openActivity(id) { $("a-key").value = id; $("a-result").value = ""; show("activity"); }
$("a-key").onchange = $("a-result").onpick = () => loadLog();
async function loadLog(older = false) {
  const mine = ++logCall, q = new URLSearchParams({ key: $("a-key").value, result: $("a-result").value }); if (older && log.length) q.set("before", log.at(-1).id);
  let d; try { d = await api("/api/activity?" + q); } catch (e) { if (mine === logCall && !(e instanceof LoggedOut)) fill($("log"), [empty(e.message, 8)]); return; }
  if (mine !== logCall) return; log = older ? [...log, ...d.rows] : d.rows; $("more").hidden = !d.more;
  fill($("log"), log.length ? log.map(r => { const t = cells([new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit", hourCycle: "h23" }), "tight muted"], [r.name || ""], [reason(r), r.ok ? "good" : "bad"], [model(r.model), "tight"], [secs(r.first_ms), "num"], [r.total_ms ? secs(r.total_ms) : "", "num"], [r.tokens_in ? num(r.tokens_in) : "", "num"], [r.tokens_out ? num(r.tokens_out) : "", "num"]); if (r.note) t.title = r.note; return t; }) : [empty("No requests match", 8)]);
}
$("more").onclick = () => loadLog(true);

/* Keys */
const limits = k => [input("number", k?.daily_limit ?? 50, { min: 1, max: 100000 }), input("number", k?.per_minute ?? 10, { min: 1, max: 1000 }),
  input("number", k ? k.max_tokens : 4096, { min: 256, max: 8192, required: false, placeholder: "No cap" })];
const capFields = tokens => [field("Max tokens per answer", tokens),
  el("p", "small muted", "Thinking counts towards max tokens, so a low cap can leave Qwen with no room to answer. Leave it empty for no cap.")];
const capBody = (day, min, tokens) => ({ daily_limit: +day.value, per_minute: +min.value, max_tokens: tokens.value === "" ? null : +tokens.value });
const capText = k => k.max_tokens ? num(k.max_tokens) + " tokens" : "None";
$("newkey").onclick = () => {
  const name = input("text", "", { maxLength: 60 }), kind = el("select"), [day, min, tokens] = limits(); kind.append(new Option("Live, for real apps", "live"), new Option("Test, for your own testing", "test"));
  dialog("New key", "Create", [field("App name", name), field("Type", kind), field("Requests a day", day, true), field("Requests a minute", min, true), ...capFields(tokens)], async () => {
    const r = await api("/api/keys", "POST", { name: name.value, kind: kind.value, ...capBody(day, min, tokens) }); refresh();
    dialog("Copy your key", "Copy and close", [el("p", "muted", "You will not see it again."), el("code", "secret", r.key)], async () => { try { await navigator.clipboard.writeText(r.key); } catch { throw new Error("Could not copy. Select the key and press Ctrl+C, then Escape."); } $("dialog").close(); toast("Key copied"); });
    $("d-cancel").hidden = true;
  });
};
function spark(k) {
  const v = [...Array(14)].map((_, i) => sum(last.usage.filter(u => u.key_id === k.id && u.day === dayBack(13 - i)), "requests")), max = Math.max(1, ...v), s = svgEl("svg", { width: 138, height: 28, role: "img", "aria-label": "Requests, last 14 days: " + v.join(", ") });
  v.forEach((n, i) => s.append(svgEl("rect", { class: n ? "v-ok" : "v-none", x: i * 10, y: n ? 27 - Math.max(2, n / max * 26) : 26, width: 7, height: n ? Math.max(2, n / max * 26) : 1 }))); return s;
}
function drawKeys() {
  const keys = last.keys.filter(k => k.id > 0 && !k.revoked_at);
  fill($("keylist"), keys.length ? keys.map(k => {
    const used = sum(last.usage.filter(u => u.key_id === k.id && u.day === last.day), "requests"), bar = el("progress"), pct = used / k.daily_limit * 100; bar.max = 100; bar.value = pct; bar.className = pct >= 100 ? "bad" : pct >= 80 ? "warn" : ""; bar.setAttribute("aria-label", "Daily limit used");
    return cells([[button(k.name, () => openActivity(k.id), "link"), el("span", "badge", k.kind === "live" ? "Live" : "Test")]], [el("code", "", `cf_${k.kind}_...${k.ends}`), "tight"], [ago(k.last_used_at), "tight"], [[`${num(used)} of ${num(k.daily_limit)}`, bar], "today"], [spark(k)], [num(k.per_minute), "num"], [capText(k), "tight"], [[
      button("Edit", () => { const [day, min, tokens] = limits(k); dialog("Edit " + k.name, "Save", [field("Requests a day", day, true), field("Requests a minute", min, true), ...capFields(tokens)], async () => { await api("/api/keys/" + k.id, "PATCH", capBody(day, min, tokens)); await done("Limits saved"); }); }),
      button("Revoke", () => dialog("Revoke " + k.name + "?", "Revoke", [el("p", "", "Apps using this key stop working at once. You cannot undo this.")], async () => { await api("/api/keys/" + k.id, "DELETE"); await done("Key revoked"); }))], "end"]);
  }) : [empty("No keys yet", 8)]);
}

/* Providers */
function drawProviders() {
  fill($("providerlist"), last.providers.map(p => cells([el("b", "", p.label)], [el("span", "state small " + (p.ready ? p.paid ? "warn" : "good" : "muted"), p.builtin ? p.ready ? "Built in" : "Unavailable" : p.ready ? p.ends ? "On, ..." + p.ends : "On, Worker secret" : p.search ? "Keyless" : "Off"), "tight"], [p.use], [p.note], [p.builtin ? "" : [
    button(p.ends ? "Replace key" : "Add key", () => {
      const key = input("password"), a = el("a", "small", "Get a key from " + p.label); a.href = p.link; a.target = "_blank"; a.rel = "noopener noreferrer";
      dialog(p.label + " key", "Save", [...(p.paid ? [el("p", "warn", "This spends your prepaid credit once the free limits are reached.")] : []), field("Key", key), a], async () => { await api("/api/providers/" + p.name, "PUT", { value: key.value }); await done(p.label + " key saved"); });
    }),
    ...(p.ends ? [button("Remove", () => dialog("Remove " + p.label + " key?", "Remove", [el("p", "", p.secret ? "The gateway goes back to the key in the Worker secret." : "The gateway stops using " + p.label + ".")], async () => { await api("/api/providers/" + p.name, "DELETE"); await done(p.label + " key removed"); }))] : [])], "end"])));
}

/* Memory */
async function loadMemory() {
  let m; try { m = await api("/api/memory"); } catch (e) { if (!(e instanceof LoggedOut)) fill($("memorylist"), [empty(e.message, 4)]); return; }
  $("m-on").checked = m.on; $("m-clear").disabled = !m.facts.length;
  $("m-size").textContent = Math.round(sum(m.facts.map(f => ({ n: f.text.length })), "n") / m.max * 100) + "% full.";
  fill($("memorylist"), m.facts.length ? m.facts.map(f => cells([f.text], [f.learned ? "Chat" : "You", "tight"], [ago(f.at), "tight"], [[
    button("Edit", () => factDialog("Edit fact", f.text, text => api("/api/memory/" + f.id, "PATCH", { text }))),
    button("Delete", async () => { try { await api("/api/memory/" + f.id, "DELETE"); toast("Deleted"); } catch (e) { toast(e.message); } loadMemory(); })], "end"])) : [empty("Nothing saved yet", 4)]);
}
function factDialog(title, value, save) { const i = input("text", value, { maxLength: 200 }); dialog(title, "Save", [field("Fact", i)], async () => { await save(i.value); $("dialog").close(); toast("Saved"); loadMemory(); }); }
$("m-add").onclick = () => factDialog("Add fact", "", text => api("/api/memory", "POST", { text }));
$("m-clear").onclick = () => dialog("Delete all memory?", "Delete all", [el("p", "", "You cannot undo this.")], async () => { await api("/api/memory", "DELETE"); $("dialog").close(); toast("Memory deleted"); loadMemory(); });
$("m-on").onchange = async e => { const on = e.target.checked; try { await api("/api/memory", "PUT", { on }); toast(on ? "Memory on" : "Memory off"); } catch (x) { e.target.checked = !on; toast(x.message); } };
async function learn(text, msg) { // runs after the answer, so it never slows the chat down
  let r; try { r = await api("/api/memory/learn", "POST", { text }); } catch { return; }
  const said = [r.saved.length && "Remembered: " + r.saved.join(" "), r.forgotten.length && "Forgot: " + r.forgotten.join(" "), r.full && "Memory is full"].filter(Boolean).join(" ");
  if (said) { const box = $("messages"), low = box.scrollHeight - box.scrollTop - box.clientHeight < 90, line = el("div", "meta", said + " "); line.append(button("Manage", () => show("memory"), "link")); msg.append(line); if (low) box.scrollTop = box.scrollHeight; if (!$("memory").hidden) loadMemory(); }
}

/* Chat */
let history_ = [], stop = null, images = [], trimNoted = false;
/* Every message resends the chat so far, which uses allowance, so only the latest part goes: at most 20 messages and about 6,000 tokens. */
const KEEP_MESSAGES = 20, KEEP_CHARS = 24000;
function recent(list) {
  let chars = 0, from = list.length;
  for (let i = list.length - 2; i >= 0 && list.length - i <= KEEP_MESSAGES; i -= 2) { // whole question-and-answer pairs
    const size = JSON.stringify(list.slice(i, i + 2)).length; if (chars + size > KEEP_CHARS && from < list.length) break; chars += size; from = i; }
  return list.slice(from);
}
/* Images: shrunk to 1024 px and sent as JPEG data URLs. qwen-free charges by pixels, about 1,000 tokens for a full-size image. */
const MAX_IMAGES = 3, MAX_SIDE = 1024;
function shrink(file) {
  return new Promise((ok, no) => {
    if (!file.type.startsWith("image/")) return no(new Error(file.name + " is not an image"));
    if (file.size > 25e6) return no(new Error(file.name + " is larger than 25 MB"));
    const read = new FileReader(); read.onerror = () => no(new Error("Could not read " + file.name));
    read.onload = () => { const img = new Image(); img.onerror = () => no(new Error("Could not open " + file.name));
      img.onload = () => { const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); ok(c.toDataURL("image/jpeg", 0.85)); };
      img.src = read.result; };
    read.readAsDataURL(file);
  });
}
async function addImages(files) {
  for (const f of [...files]) {
    if (images.length >= MAX_IMAGES) { toast(`Up to ${MAX_IMAGES} images a message`); break; }
    try { images.push(await shrink(f)); } catch (e) { toast(e.message); }
  }
  drawAttached();
}
function thumb(url) { const i = el("img"); i.src = url; i.alt = "Attached image"; return i; }
function drawAttached() {
  $("attached").hidden = !images.length;
  $("attached").replaceChildren(...images.map((url, n) => { const d = el("div", "thumb"); d.append(thumb(url), button("\u00d7", () => { images.splice(n, 1); drawAttached(); $("text").focus(); }, "remove")); d.lastChild.setAttribute("aria-label", "Remove image"); return d; }));
}
$("attach").onclick = () => $("file").click();
$("file").onchange = e => { addImages(e.target.files); e.target.value = ""; };
$("text").onpaste = e => { const f = [...(e.clipboardData?.files || [])].filter(x => x.type.startsWith("image/")); if (f.length) { e.preventDefault(); addImages(f); } };
$("chat").ondragover = e => { if ([...e.dataTransfer.items].some(i => i.kind === "file")) e.preventDefault(); };
$("chat").ondrop = e => { const f = [...e.dataTransfer.files].filter(x => x.type.startsWith("image/")); if (f.length) { e.preventDefault(); addImages(f); } };
$("web").checked = localStorage.web === "on";
$("web").onchange = e => { localStorage.web = e.target.checked ? "on" : "off"; };
function sourceList(list) { // links built as DOM nodes, and only http(s), so a result cannot inject anything
  const box = el("div", "meta sources", "Sources: ");
  list.filter(s => /^https?:\/\//i.test(s.url)).forEach((s, i) => { const a = el("a", "", s.title || s.url); a.href = s.url; a.target = "_blank"; a.rel = "noopener noreferrer"; if (i) box.append(" · "); box.append(a); });
  return box;
}
async function send(text, pics = []) {
  const box = $("messages"), near = () => box.scrollHeight - box.scrollTop - box.clientHeight < 90;
  const mine = el("div", "msg user", text), msg = el("div", "msg"), think = el("details", "think"), thought = el("div"), out = el("div"), meta = el("div", "meta", "Waiting for the model");
  if (pics.length) { const strip = el("div", "pics"); strip.append(...pics.map(thumb)); mine.append(strip); }
  think.append(el("summary", "", "Thinking"), thought); think.hidden = true; msg.append(think, out, meta); box.append(mine, msg); box.scrollTop = box.scrollHeight;
  stop = new AbortController(); $("send").textContent = "Stop"; const t0 = performance.now(); let first = 0, answer = "", tokens = 0, pieces = 0, model = "", failed = "", note = "", cut = false, drawn = 0, sources = null, searchFailed = "";
  const kept = recent(history_), trimmed = kept.length < history_.length && !trimNoted; if (trimmed) trimNoted = true;
  const messages = [...($("strict").checked ? [{ role: "system", content: STRICT + ($("web").checked ? "" : OFFLINE) }] : []), ...kept, { role: "user", content: pics.length ? [{ type: "text", text }, ...pics.map(url => ({ type: "image_url", image_url: { url } }))] : text }];
  const kind = $("c-kind").value, web = $("web").checked, run = async extra => {
    cut = false; let used = 0;
    const r = await fetch("/api/chat", { method: "POST", signal: stop.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, model: $("c-model").value, stream: true, messages, search: web, ...extra }) });
    if (r.status === 401) { showLogin(); throw new Error("Log in again."); }
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error?.message || `The gateway answered with error ${r.status}. Try again.`); }
    const found = r.headers.get("X-Search"), lost = r.headers.get("X-Search-Error");
    if (found) { try { sources = JSON.parse(decodeURIComponent(found)); } catch { } } if (lost) searchFailed = decodeURIComponent(lost);
    model = r.headers.get("X-Model"); const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = "";
    for (;;) { const { value, done } = await reader.read(); if (done) break; buf += value; const lines = buf.split("\n"); buf = lines.pop(); const keep = near();
      for (const l of lines) { if (!l.startsWith("data: {")) continue; const d = JSON.parse(l.slice(6)); if (d.error) throw new Error(d.error.message || "The provider stopped early"); used = d.usage?.completion_tokens || used;
        for (const c of d.choices || []) { if (c.finish_reason === "length") cut = true; const a = c.delta?.content || "", b = c.delta?.reasoning_content || c.delta?.reasoning || ""; if (a || b) { first ||= performance.now(); pieces++; } answer += a; if (b) { think.hidden = false; thought.textContent += b; } } }
      if (performance.now() - drawn > 80) { markdown(out, answer); drawn = performance.now(); if (first) meta.textContent = answer ? "Writing" : "Thinking"; }
      if (keep) box.scrollTop = box.scrollHeight; }
    tokens += used;
  };
  try {
    await run();
    // Thinking counts towards the length limit and can use all of it. Ask once more without thinking, so the tokens already spent still lead to an answer.
    if (!answer.trim() && cut) { answer = ""; note = "Thinking ran too long, so this was answered without it and may be less accurate"; meta.textContent = "Thinking ran too long. Answering without it"; await run({ max_tokens: 2048, chat_template_kwargs: { enable_thinking: false }, ...(web ? sources ? { results: sources } : { search: false } : {}) }); /* sends back the search results, so it does not search again */ }
    if (trimmed) note = [note, "Older messages are no longer sent, to save allowance. Start a new chat for a fresh topic"].filter(Boolean).join(". ");
    if (searchFailed) note = [note, "Web search failed (" + searchFailed + "), so this was answered without it"].filter(Boolean).join(". ");
    if (!answer.trim()) failed = "The model sent an empty answer. Try again.";
    else if (cut) note = [note, "Cut off at the length limit. Send \"continue\" for the rest"].filter(Boolean).join(". ");
  } catch (e) { failed = e.name === "AbortError" ? "Stopped" : e instanceof TypeError ? "Connection lost" : e.message; }
  const keep = near(); markdown(out, answer); const end = performance.now(), n = tokens || pieces;
  meta.textContent = [failed || note, model, first && ((first - t0) / 1000).toFixed(2) + " s to first token", first && n > 1 && Math.round(n / Math.max((end - first) / 1000, .01)) + " tokens/s", first && ((end - t0) / 1000).toFixed(1) + " s total"].filter(Boolean).join(", ");
  if (failed) meta.classList.add("bad");
  if (sources?.length && answer) msg.append(sourceList(sources));
  // Images are not kept in the history: resending them with every message would use the allowance fast.
  if (answer) history_.push({ role: "user", content: pics.length ? `${text}\n[${pics.length === 1 ? "An image was attached here and is" : pics.length + " images were attached here and are"} no longer visible to you.]` : text }, { role: "assistant", content: answer });
  else if (failed !== "Stopped") { $("text").value ||= text; fit(); if (!images.length) { images = pics; drawAttached(); } }
  if (keep) box.scrollTop = box.scrollHeight; stop = null; $("send").textContent = "Send"; refresh();
  if (answer && kind !== "test") learn(text, msg);
}
$("ask").onsubmit = e => { e.preventDefault(); if (stop) return stop.abort(); const t = $("text").value.trim(); if (t || images.length) { const pics = images; images = []; drawAttached(); $("text").value = ""; fit(); send(t || (pics.length > 1 ? "Describe these images." : "Describe this image."), pics); } };
$("text").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!stop) $("ask").requestSubmit(); } };
function newChat() { stop?.abort(); history_ = []; images = []; trimNoted = false; drawAttached(); $("messages").replaceChildren(); }
$("clear").onclick = () => { newChat(); $("text").focus(); };
function fit() { const t = $("text"); t.style.height = "auto"; t.style.height = Math.min(200, Math.max(38, t.scrollHeight)) + "px"; t.style.overflowY = t.scrollHeight > 200 ? "auto" : "hidden"; }
$("text").oninput = fit;

/* Bots: a saved prompt + knowledge base per client, tested here against the free Live route before wiring WhatsApp. */
let bot = null, botModels = [], botHist = [], botStop = null, botDirty = false;
const BOT_MAX_KB = 40000;
function setBotSaved(dirty) {
  botDirty = dirty; const s = $("b-saved");
  s.textContent = dirty ? "Unsaved changes" : bot?.updated_at ? "Saved " + ago(bot.updated_at) : "";
  s.className = "small " + (dirty ? "warn" : "muted");
}
function botKbSize() { const n = $("b-knowledge").value.length; $("b-kb-size").textContent = `${num(n)} / ${num(BOT_MAX_KB)} characters`; $("b-kb-size").className = "small " + (n > BOT_MAX_KB ? "bad" : "muted"); }
async function loadBots() {
  let d; try { d = await api("/api/bots"); } catch (e) { if (!(e instanceof LoggedOut)) toast(e.message); return; }
  botModels = d.models; const sel = $("b-list"), want = bot?.id ?? (Number(sel.value) || null);
  sel.replaceChildren(...d.bots.map(b => new Option(b.name, b.id)));
  $("b-empty").hidden = d.bots.length > 0; $("b-editor").hidden = d.bots.length === 0;
  if (!d.bots.length) { bot = null; return; }
  const pick = d.bots.some(b => b.id === want) ? want : d.bots[0].id; sel.value = pick; await openBot(pick);
}
async function openBot(id) {
  let d; try { d = await api("/api/bots/" + id); } catch (e) { if (!(e instanceof LoggedOut)) toast(e.message); return; }
  bot = d.bot; const sel = $("b-model"); if (sel.options.length !== botModels.length) sel.replaceChildren(...botModels.map(m => new Option(m, m)));
  $("b-name").value = bot.name; $("b-model").value = bot.model; $("b-max").value = bot.max_tokens ?? "";
  $("b-prompt").value = bot.system_prompt; $("b-knowledge").value = bot.knowledge; botKbSize(); setBotSaved(false); botNewChat();
}
["b-name", "b-max", "b-prompt", "b-knowledge"].forEach(id => $(id).oninput = () => { setBotSaved(true); if (id === "b-knowledge") botKbSize(); });
$("b-model").onchange = () => setBotSaved(true);
$("b-list").onchange = async () => {
  const id = Number($("b-list").value);
  if (botDirty && !confirm("Discard unsaved changes to this bot?")) { $("b-list").value = bot.id; return; }
  await openBot(id);
};
$("b-new").onclick = () => { const name = input("text", "", { maxLength: 60 }); dialog("New bot", "Create", [field("Name", name)], async () => {
  const r = await api("/api/bots", "POST", { name: name.value.trim() }); $("dialog").close(); toast("Bot created"); bot = { id: r.id }; await loadBots(); $("b-name").focus();
}); };
$("b-save").onclick = async () => {
  if (!bot?.id) return; const body = { name: $("b-name").value.trim(), model: $("b-model").value, max_tokens: $("b-max").value === "" ? null : +$("b-max").value, system_prompt: $("b-prompt").value, knowledge: $("b-knowledge").value };
  $("b-save").disabled = true;
  try { await api("/api/bots/" + bot.id, "PATCH", body); } catch (e) { toast(e.message); $("b-save").disabled = false; return; }
  $("b-save").disabled = false; bot = { ...bot, ...body, updated_at: Date.now() };
  const opt = [...$("b-list").options].find(o => +o.value === bot.id); if (opt) opt.textContent = bot.name; setBotSaved(false); toast("Saved");
};
$("b-delete").onclick = () => { if (!bot?.id) return; dialog("Delete " + bot.name + "?", "Delete", [el("p", "", "This removes the bot's prompt and knowledge base. You cannot undo this.")], async () => {
  await api("/api/bots/" + bot.id, "DELETE"); $("dialog").close(); toast("Bot deleted"); bot = null; await loadBots();
}); };
function botNewChat() { botStop?.abort(); botHist = []; $("b-messages").replaceChildren(); }
$("b-clear").onclick = () => { botNewChat(); $("b-text").focus(); };
function botFit() { const t = $("b-text"); t.style.height = "auto"; t.style.height = Math.min(160, Math.max(38, t.scrollHeight)) + "px"; }
$("b-text").oninput = botFit;
$("b-text").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!botStop) $("b-ask").requestSubmit(); } };
$("b-ask").onsubmit = e => { e.preventDefault(); if (botStop) return botStop.abort(); if (!bot?.id) return toast("Create a bot first"); const t = $("b-text").value.trim(); if (!t) return; $("b-text").value = ""; botFit(); botSend(t); };
async function botSend(text) {
  const box = $("b-messages"), near = () => box.scrollHeight - box.scrollTop - box.clientHeight < 90;
  const mine = el("div", "msg user", text), msg = el("div", "msg"), think = el("details", "think"), thought = el("div"), out = el("div"), meta = el("div", "meta", "Waiting for the model");
  think.append(el("summary", "", "Thinking"), thought); think.hidden = true; msg.append(think, out, meta); box.append(mine, msg); box.scrollTop = box.scrollHeight;
  const convo = [...botHist, { role: "user", content: text }];
  botStop = new AbortController(); $("b-send").textContent = "Stop"; const t0 = performance.now();
  let first = 0, answer = "", model = "", failed = "", drawn = 0, cut = false;
  try {
    const r = await fetch("/api/bots/" + bot.id + "/test", { method: "POST", signal: botStop.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: convo.slice(-16), stream: true }) });
    if (r.status === 401) { showLogin(); throw new Error("Log in again."); }
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error?.message || `The gateway answered with error ${r.status}.`); }
    model = r.headers.get("X-Model"); const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break; buf += value; const lines = buf.split("\n"); buf = lines.pop(); const keep = near();
      for (const l of lines) { if (!l.startsWith("data: {")) continue; const d = JSON.parse(l.slice(6)); if (d.error) throw new Error(d.error.message || "The provider stopped early");
        for (const c of d.choices || []) { if (c.finish_reason === "length") cut = true; const a = c.delta?.content || "", b = c.delta?.reasoning_content || c.delta?.reasoning || ""; if (a || b) first ||= performance.now(); answer += a; if (b) { think.hidden = false; thought.textContent += b; } } }
      if (performance.now() - drawn > 80) { markdown(out, answer); drawn = performance.now(); if (first) meta.textContent = answer ? "Writing" : "Thinking"; }
      if (keep) box.scrollTop = box.scrollHeight;
    }
    if (!answer.trim()) failed = cut ? "Thinking used the whole length limit before answering. Raise max tokens, or use fast-free." : "The model sent an empty answer. Try again.";
  } catch (e) { failed = e.name === "AbortError" ? "Stopped" : e instanceof TypeError ? "Connection lost" : e.message; }
  const keep = near(); markdown(out, answer); const end = performance.now();
  meta.textContent = [failed || (cut ? "Cut off at the length limit" : ""), model, first && ((end - t0) / 1000).toFixed(1) + " s total"].filter(Boolean).join(", ") || model || "No answer";
  if (failed) meta.classList.add("bad");
  if (answer) botHist = [...convo, { role: "assistant", content: answer }];
  else if (failed !== "Stopped") { $("b-text").value ||= text; botFit(); }
  if (keep) box.scrollTop = box.scrollHeight; botStop = null; $("b-send").textContent = "Send"; refresh();
}

/* API docs: one card per heading */
fetch("/apps.md").then(r => r.text()).then(t => $("docs").replaceChildren(...t.replaceAll("{{BASE}}", base).split(/^(?=## )/m).filter(x => x.trim()).map(part => { const c = el("article", "card doc"); markdown(c, part, 0); return c; }))).catch(() => { $("docs").textContent = "The docs could not load. Reload the page."; });

api("/api/overview").then(d => { last = d; showApp(); }).catch(() => showLogin());
/* Refresh once a minute, and when the tab comes back into view. Every refresh reads a few hundred database rows, so not more often. */
function tick() { if (document.hidden || $("app").hidden || $("dialog").open) return; refresh(); if (!$("activity").hidden && log.length <= 50) loadLog(); }
setInterval(tick, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
