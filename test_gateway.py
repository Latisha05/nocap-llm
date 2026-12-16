"""Offline tests: python -m unittest -v"""
import json, os, tempfile, threading, unittest, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import gateway

hits = []

class Fake(BaseHTTPRequestHandler):
    """Upstream whose behaviour depends on the first path segment."""
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        kind = self.path.split("/")[1]
        hits.append((kind, body))
        if kind == "limited":
            self.send_response(429); self.send_header("Retry-After", "120"); self.end_headers()
        elif kind == "burst" and len(hits) < 3:
            self.send_response(429); self.send_header("Retry-After", "1"); self.end_headers()
        elif kind == "broken":
            self.send_response(500); self.end_headers()
        else:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream" if body.get("stream") else "application/json")
            self.end_headers()
            self.wfile.write(b"data: a\n\ndata: [DONE]\n\n" if body.get("stream") else b'{"ok":true}')
    def log_message(self, *a): pass

def serve(handler):
    s = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s.server_port

class GatewayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.up, cls.gw = serve(Fake), serve(gateway.Handler)

    def setUp(self):
        hits.clear(); gateway.cooldown.clear(); gateway.next_slot.clear()

    def use(self, *kinds, **extra):
        f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump([{"name": k, "base_url": f"http://127.0.0.1:{self.up}/{k}", "model": "m-" + k,
                    **extra.get(k, {})} for k in kinds], f)
        f.close(); self.addCleanup(os.unlink, f.name)
        gateway.CONFIG = gateway.Path(f.name)

    def post(self, headers=None, **body):
        req = urllib.request.Request(f"http://127.0.0.1:{self.gw}/v1/chat/completions",
            json.dumps({"model": "qwen-free", "messages": [], **body}).encode(), headers or {})
        with urllib.request.urlopen(req) as r:
            return r.headers["X-Provider"], r.read()

    def test_falls_back_and_respects_retry_after(self):
        self.use("limited", "broken", "good")
        self.assertEqual(self.post()[0], "good")
        self.assertEqual(self.post()[0], "good")
        self.assertEqual([h[0] for h in hits], ["limited", "broken", "broken", "good", "good"])

    def test_short_rate_limit_is_waited_out(self):
        self.use("burst", "good")
        self.assertEqual(self.post()[0], "burst")
        self.assertEqual(len(hits), 3)

    def test_streaming_passthrough_and_model_rewrite(self):
        self.use("good")
        self.assertEqual(self.post(stream=True)[1], b"data: a\n\ndata: [DONE]\n\n")
        self.assertEqual(hits[0][1]["model"], "m-good")

    def test_size_limits(self):
        self.use("small", "good", small={"max_input": 10}, good={"max_output": 50})
        self.assertEqual(self.post(max_tokens=999, pad="x" * 500)[0], "good")
        self.assertEqual(hits[0][1]["max_tokens"], 50)

    def test_missing_key_is_skipped(self):
        self.use("nokey", "good", nokey={"key_env": "SURELY_UNSET_KEY"})
        self.assertEqual(self.post()[0], "good")

    def test_all_fail_gives_503(self):
        self.use("broken")
        with self.assertRaises(urllib.error.HTTPError) as e: self.post()
        self.assertEqual(e.exception.code, 503); e.exception.close()

    def api(self, path, body, **headers):
        req = urllib.request.Request(f"http://127.0.0.1:{self.gw}{path}", json.dumps(body).encode(), headers)
        with urllib.request.urlopen(req) as r: return json.load(r)

    def test_keys_are_saved_and_never_returned(self):
        self.use("good", good={"key_env": "TEST_ONLY_KEY"})
        with tempfile.TemporaryDirectory() as d:
            old, gateway.ENV_FILE = gateway.ENV_FILE, gateway.Path(d) / ".env"
            self.addCleanup(setattr, gateway, "ENV_FILE", old)
            self.addCleanup(os.environ.pop, "TEST_ONLY_KEY", None)
            gateway.ENV_FILE.write_text("OTHER=keep\n")
            own = {"Origin": f"http://127.0.0.1:{self.gw}"}
            self.api("/api/keys", {"name": "TEST_ONLY_KEY", "value": " secret-value-1234 "}, **own)
            self.assertEqual(gateway.ENV_FILE.read_text(), "OTHER=keep\nTEST_ONLY_KEY=secret-value-1234\n")
            with urllib.request.urlopen(f"http://127.0.0.1:{self.gw}/api/status") as r: text = r.read().decode()
            self.assertNotIn("secret-value", text)
            self.assertIn('"ready"', text)
            for bad in ({"name": "PATH", "value": "x" * 20}, {"name": "TEST_ONLY_KEY", "value": "abcdefgh\nX=1"}):
                with self.assertRaises(urllib.error.HTTPError) as e: self.api("/api/keys", bad)
                self.assertEqual(e.exception.code, 400); e.exception.close()
            with self.assertRaises(urllib.error.HTTPError) as e:
                self.api("/api/keys", {"name": "TEST_ONLY_KEY", "value": ""}, Origin="https://evil.example")
            self.assertEqual(e.exception.code, 403); e.exception.close()
            self.api("/api/keys", {"name": "TEST_ONLY_KEY", "value": ""})
            self.assertNotIn("TEST_ONLY_KEY", os.environ)

    def test_browser_requests_rejected(self):
        self.use("good")
        for h in ({"Origin": "https://evil.example"}, {"Host": "evil.example"}):
            with self.assertRaises(urllib.error.HTTPError) as e: self.post(h)
            self.assertEqual(e.exception.code, 403); e.exception.close()
        self.assertEqual(hits, [])

    def code(self, path, headers=None, body=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.gw}{path}", body, headers or {})
        try:
            with urllib.request.urlopen(req) as r: return r.status
        except urllib.error.HTTPError as e:
            e.close(); return e.code

    def test_tunnel_needs_secret_and_reaches_only_v1(self):
        self.use("good")
        os.environ["GATEWAY_SECRET"] = "s3cret"
        self.addCleanup(os.environ.pop, "GATEWAY_SECRET", None)
        chat, good = "/v1/chat/completions", {"X-Gateway-Secret": "s3cret"}
        # Direct local calls need no secret.
        for path, body in ((chat, b"{}"), ("/v1/models", None), ("/api/status", None), ("/", None)):
            self.assertEqual(self.code(path, body=body), 200, path)
        # Tunneled calls also come from 127.0.0.1; any one of these signs marks them.
        for sign in ({"Host": "gw.example"}, {"Host": "localhost"}, {"Cf-Ray": "1"}, {"X-Forwarded-For": "1.2.3.4"}):
            hits.clear()
            for bad in ({}, {"X-Gateway-Secret": "wrong"}, {"X-Gateway-Secret": "\xe9"}):
                self.assertEqual(self.code(chat, {**sign, **bad}, b"{}"), 403)
                self.assertEqual(self.code("/v1/models", {**sign, **bad}), 403)
            self.assertEqual(hits, [])
            self.assertEqual(self.code(chat, {**sign, **good}, b"{}"), 200)
            self.assertEqual(self.code("/v1/models", {**sign, **good}), 200)
            for path, body in (("/", None), ("/api/status", None), ("/api/docs", None), ("/api/keys", b"{}"),
                               ("/api/speed", b"{}"), ("/v1/other", None), ("/v1/../api/status", None)):
                self.assertEqual(self.code(path, {**sign, **good}, body), 403, path)

if __name__ == "__main__":
    unittest.main()
