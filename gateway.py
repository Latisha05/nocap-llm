"""Local OpenAI-compatible gateway that tries free Qwen providers in order.

  python gateway.py           serve on http://127.0.0.1:8788/v1  (model: qwen-free)
                              dashboard on http://127.0.0.1:8788/
  python gateway.py --check   send one tiny request to every configured provider

Standard library only. Providers live in providers.json, keys in .env.
"""
import collections, json, os, re, secrets, socketserver, subprocess, sys, threading, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("QWEN_GATEWAY_PORT", "8788"))
CONFIG = Path(os.environ.get("QWEN_GATEWAY_CONFIG", HERE / "providers.json"))
ENV_FILE = Path(os.environ.get("QWEN_GATEWAY_ENV", HERE / ".env"))
MODEL = "qwen-free"
LOG = HERE / "gateway.log"
cooldown = {}  # provider name -> unix time when it may be tried again
next_slot = {}  # provider name -> earliest time for its next request
slot_lock = threading.Lock()
env_lock = threading.Lock()
STARTED = time.time()
recent = collections.deque(maxlen=50)  # request timings only, never prompts or answers
speed = {}  # provider name -> last speed test result
REMOTE_ALLOWED = {("GET", "/v1/models"), ("POST", "/v1/chat/completions")}  # all a tunnel may reach
PROXY_HEADERS = ("X-Gateway-Secret", "X-Forwarded-For", "X-Forwarded-Host", "Forwarded", "CDN-Loop")
RETRY_WAIT = 20  # wait out a rate limit this short (seconds) instead of failing over


def log(*parts):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + " ".join(str(p) for p in parts)
    try:
        print(line, flush=True)
    except (OSError, ValueError):
        pass  # no console when running hidden under pythonw
    if "--log" in sys.argv:
        try:
            if LOG.exists() and LOG.stat().st_size > 1_000_000:
                LOG.replace(LOG.with_suffix(".old.log"))
            with LOG.open("a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass  # logging must never break a request


def load_env():
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
            key, sep, value = line.partition("=")
            if sep and not key.strip().startswith("#") and value.strip():
                os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def needed_vars(p):
    """Environment variables a provider needs: account id in the URL, then its key."""
    return re.findall(r"\$\{(\w+)\}", p["base_url"]) + ([p["key_env"]] if p.get("key_env") else [])


def all_providers():
    return [p for p in json.loads(CONFIG.read_text(encoding="utf-8")) if p.get("enabled", True)]


def providers():
    """Enabled providers whose environment variables are all set."""
    ready = []
    for p in all_providers():
        if all(os.environ.get(n) for n in needed_vars(p)):
            url = re.sub(r"\$\{(\w+)\}", lambda m: os.environ[m[1]], p["base_url"])
            ready.append({**p, "base_url": url.rstrip("/")})
    return ready


def save_key(name, value):
    """Set or (with an empty value) remove one key, in .env and in this process."""
    if name not in {n for p in all_providers() for n in needed_vars(p)}:
        raise ValueError("unknown key name")
    value = value.strip()
    if value and not re.fullmatch(r"[\w.\-]{8,400}", value, re.ASCII):
        raise ValueError("that does not look like a key: use only the key itself, with no spaces or quotes")
    with env_lock:
        lines = ENV_FILE.read_text(encoding="utf-8-sig").splitlines() if ENV_FILE.exists() else []
        lines = [x for x in lines if x.partition("=")[0].strip() != name] + [f"{name}={value}"]
        temp = ENV_FILE.with_name(ENV_FILE.name + ".tmp")
        temp.unlink(missing_ok=True)
        temp.touch(mode=0o600)  # on Linux, new files are otherwise readable by every user
        temp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        os.replace(temp, ENV_FILE)
        if value:
            os.environ[name] = value
        else:
            os.environ.pop(name, None)
    for p in all_providers():
        if name in needed_vars(p):
            cooldown.pop(p["name"], None)
            speed.pop(p["name"], None)
    log("key", name, "saved" if value else "removed")


def status():
    now, ready = time.time(), {p["name"] for p in providers()}
    rows = []
    for p in all_providers():
        wait = max(0, cooldown.get(p["name"], 0) - now)
        rows.append({
            "name": p["name"], "label": p.get("label", p["name"]), "model": p["model"],
            "state": "no_key" if p["name"] not in ready else "resting" if wait else "ready",
            "rest_seconds": round(wait), "speed": speed.get(p["name"]),
            "limits": p.get("limits", ""), "get_key": p.get("get_key", ""),
            "keys": [{"name": n, "set": bool(os.environ.get(n)),
                      "ends": os.environ.get(n, "")[-4:]} for n in needed_vars(p)]})
    return {"model": MODEL, "uptime": round(now - STARTED), "providers": rows, "recent": list(recent)[::-1]}


def speed_test(name):
    """Stream one real answer from one provider and time it."""
    p = next((p for p in providers() if p["name"] == name), None)
    if not p:
        raise ValueError("add this provider's key first")
    result = {"at": time.time(), "ok": False}
    try:
        pace(p)
        start = time.time()
        first, tokens, pieces = None, 0, 0
        with call(p, {"stream": True, "stream_options": {"include_usage": True}, "max_tokens": 1200, "messages": [
                {"role": "user", "content": "Explain in about 150 words how a bicycle stays upright."}]}) as resp:
            for line in resp:
                if not line.startswith(b"data: {"):
                    continue
                data = json.loads(line[6:])
                tokens = (data.get("usage") or {}).get("completion_tokens") or tokens
                for choice in data.get("choices", []):
                    d = choice.get("delta", {})
                    if d.get("content") or d.get("reasoning_content") or d.get("reasoning"):
                        pieces += 1
                        first = first or time.time()
        if not first:
            raise OSError("the provider sent an empty answer")
        end = time.time()
        result.update(ok=True, first_token=round(first - start, 2), total=round(end - start, 2),
                      tokens_per_second=round((tokens or pieces) / max(end - first, 0.01)))
        cooldown.pop(name, None)
    except urllib.error.HTTPError as e:
        result["error"] = {401: "Key rejected", 403: "Key rejected or no access", 404: "Model not found",
                           429: "Rate limit reached, try later"}.get(e.code, f"HTTP {e.code}")
        e.close()
    except (OSError, ValueError) as e:
        result["error"] = str(e)[:200]
    speed[name] = result
    return result


def call(p, body):
    body = {"temperature": 0.2, **body, "model": p["model"]}  # low temperature: fewer made-up facts
    cap = p.get("max_output")
    for field in ("max_tokens", "max_completion_tokens"):
        if cap and body.get(field):
            body[field] = min(body[field], cap)
    headers = {"Content-Type": "application/json", "User-Agent": "qwen-gateway/1.0"}
    if p.get("key_env"):
        headers["Authorization"] = "Bearer " + os.environ[p["key_env"]]
    req = urllib.request.Request(p["base_url"] + "/chat/completions",
                                 json.dumps(body).encode(), headers)
    return urllib.request.urlopen(req, timeout=p.get("timeout", 180))


def pace(p):
    """Space requests out so bursts queue here instead of being rejected upstream."""
    if p.get("rpm"):
        with slot_lock:
            slot = max(time.time(), next_slot.get(p["name"], 0))
            next_slot[p["name"]] = slot + 60 / p["rpm"]
        time.sleep(max(0, slot - time.time()))


def call_patiently(p, body):
    """Call a provider, waiting out short rate limits and one-off server errors."""
    for attempt in range(5):
        pace(p)
        try:
            return call(p, body)
        except urllib.error.HTTPError as e:
            wait = float("inf")
            if e.code == 429:
                wait = pause_for(e) if e.headers.get("Retry-After") else 3 * 2 ** attempt
            elif e.code >= 500 and attempt == 0:
                wait = 1
            if wait > RETRY_WAIT or attempt == 4:
                raise
            log(f"{p['name']}: HTTP {e.code}, retrying in {wait:.0f}s")
            e.close()
            time.sleep(wait)


def pause_for(err):
    """Seconds to rest a provider after an HTTP error."""
    if err.code == 429:
        try:
            return max(1, float(err.headers.get("Retry-After", 60)))
        except ValueError:
            return 60
    if err.code in (401, 402, 403, 404):
        return 3600  # bad key, no quota or model removed: retrying will not help
    return 30 if err.code >= 500 else 0


def route(body):
    """Return (provider, response), or (None, [reasons]) if nobody could answer."""
    reasons = []
    estimate = len(json.dumps(body, ensure_ascii=False)) // 4  # rough token count
    for p in providers():
        name, wait = p["name"], cooldown.get(p["name"], 0) - time.time()
        if wait > 0:
            reasons.append(f"{name}: cooling down {wait:.0f}s")
            continue
        if estimate > p.get("max_input", 10**9):
            reasons.append(f"{name}: request too large (~{estimate} tokens)")
            continue
        try:
            return p, call_patiently(p, body)
        except urllib.error.HTTPError as e:
            cooldown[name] = time.time() + pause_for(e)
            detail = e.read(300).decode("utf-8", "replace").replace("\n", " ")
            reasons.append(f"{name}: HTTP {e.code} {detail}")
        except OSError as e:  # connection refused, DNS failure, timeout
            cooldown[name] = time.time() + 15
            reasons.append(f"{name}: {e}")
        log("fallback:", reasons[-1][:300])
    return None, reasons or ["no provider configured: add a key to .env"]


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, data):
        raw = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def fail(self, status, message):
        self.reply(status, {"error": {"message": message, "type": "gateway_error"}})

    def tunneled(self):
        """True unless this is clearly a direct call from this PC. The address alone cannot
        tell: cloudflared runs here, so tunneled requests also come from 127.0.0.1."""
        port = self.server.server_port
        return (self.client_address[0] not in ("127.0.0.1", "::1")
                or self.headers.get("Host", "") not in (f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}")
                or any(h in self.headers for h in PROXY_HEADERS)
                or any(h.lower().startswith("cf-") for h in self.headers))

    def allowed(self):
        """Allow local programs and our own dashboard. Refuse other web pages, which
        could otherwise spend your quota or change your keys. With GATEWAY_SECRET set,
        also allow tunneled requests that carry it, but only to REMOTE_ALLOWED."""
        secret = os.environ.get("GATEWAY_SECRET")
        if secret and self.tunneled():
            sent = self.headers.get("X-Gateway-Secret", "")
            if not secrets.compare_digest(sent.encode("utf-8", "replace"), secret.encode()):
                self.fail(403, "missing or wrong X-Gateway-Secret")
            elif (self.command, self.path.partition("?")[0]) not in REMOTE_ALLOWED:
                self.fail(403, "this path is not available remotely")
            else:
                return True
            return False
        host, origin = self.headers.get("Host", ""), self.headers.get("Origin")
        if host.rsplit(":", 1)[0] in ("127.0.0.1", "localhost", "[::1]") and origin in (None, f"http://{host}"):
            return True
        self.fail(403, "only local programs and the dashboard may use this gateway")
        return False

    def page(self):
        nonce = secrets.token_urlsafe(16)
        raw = (HERE / "dashboard.html").read_text(encoding="utf-8").replace("__NONCE__", nonce).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; connect-src 'self'; img-src data:; "
                         f"style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'; "
                         "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if not self.allowed():
            return
        path = self.path.partition("?")[0]
        if path == "/v1/models":
            self.reply(200, {"object": "list", "data": [
                {"id": MODEL, "object": "model", "owned_by": "local"}]})
        elif path == "/":
            self.page()
        elif path == "/api/status":
            self.reply(200, status())
        elif path == "/api/docs":
            self.reply(200, {"markdown": (HERE / "APPS.md").read_text(encoding="utf-8")})
        else:
            self.fail(404, "unknown path")

    def do_POST(self):
        if not self.allowed():
            return
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self.fail(400, "body must be a JSON object")
        try:
            if self.path == "/v1/chat/completions":
                self.chat(body)
            elif self.path == "/api/speed":
                self.reply(200, speed_test(str(body.get("provider"))))
            elif self.path == "/api/keys":
                save_key(str(body.get("name")), str(body.get("value") or ""))
                self.reply(200, {"ok": True})
            else:
                self.fail(404, "only /v1/chat/completions is supported")
        except ValueError as e:
            self.fail(400, str(e))

    def chat(self, body):
        start = time.time()
        p, resp = route(body)
        if p is None:
            recent.append({"at": start, "ok": False, "error": " | ".join(resp)[:300]})
            return self.fail(503, "All providers failed. " + " | ".join(resp))
        log(f"served by {p['name']} ({p['model']})")
        entry = {"at": start, "ok": True, "provider": p["name"], "model": p["model"]}
        tail = b""
        with resp:
            self.send_response(resp.status)
            kind = resp.headers.get("Content-Type", "application/json")
            if "charset" not in kind:
                kind += "; charset=utf-8"  # Windows PowerShell garbles text without this
            self.send_header("Content-Type", kind)
            self.send_header("X-Provider", p["name"])
            self.send_header("X-Model", p["model"])
            self.end_headers()  # HTTP/1.0: closing the connection ends the body
            try:
                while chunk := resp.read1(65536):
                    entry.setdefault("first_byte", round(time.time() - start, 2))
                    tail = (tail + chunk)[-4096:]
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except OSError as e:
                entry["ok"], entry["error"] = False, "stopped before the end"
                log("stream ended early:", e)
        entry["total"] = round(time.time() - start, 2)
        if used := re.findall(rb'"completion_tokens":\s*(\d+)', tail):
            entry["tokens"] = int(used[-1])
        recent.append(entry)

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    # On Windows, reuse would let two copies share the port. Elsewhere it is safe, and without it
    # a restart can fail for up to a minute while old connections close.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True
    request_queue_size = 128  # the default of 5 refuses connections in a burst

    def server_bind(self):
        # HTTPServer does a reverse DNS lookup here, which can stall startup for seconds.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def check():
    ready = providers()
    if not ready:
        print("No provider configured. Copy .env.example to .env and add a key.")
    for p in ready:
        start = time.time()
        try:
            with call(p, {"max_tokens": 1000, "messages": [
                    {"role": "user", "content": "Reply with exactly: ok"}]}) as r:
                text = json.load(r)["choices"][0]["message"].get("content")
            print(f"PASS {p['name']:<12} {time.time() - start:5.1f}s  {p['model']}  {text!r}")
        except urllib.error.HTTPError as e:
            print(f"FAIL {p['name']:<12} HTTP {e.code} {e.read(200).decode('utf-8', 'replace')}")
        except Exception as e:
            print(f"FAIL {p['name']:<12} {e}")


def supervise():
    """Keep one gateway alive: restart it whenever it exits."""
    args = [sys.executable, __file__] + (["--log"] if "--log" in sys.argv else [])
    while True:
        started = time.time()
        code = subprocess.run(args, stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
        ran = time.time() - started
        if ran > 5:
            log(f"gateway exited with code {code}, restarting")
        time.sleep(1 if ran > 5 else 10)  # quick exit: port busy or broken config


if __name__ == "__main__":
    if "--supervise" in sys.argv:
        supervise()  # does not load .env: children must read the current keys themselves
    load_env()
    if "--check" in sys.argv:
        check()
    else:
        try:
            server = Server(("127.0.0.1", PORT), Handler)
        except OSError:
            log(f"port {PORT} is already in use (gateway already running?)")
            sys.exit(1)
        log(f"listening on http://127.0.0.1:{PORT}/v1 model={MODEL} providers:",
            ", ".join(p["name"] for p in providers()) or "NONE (see .env.example)")
        server.serve_forever()
