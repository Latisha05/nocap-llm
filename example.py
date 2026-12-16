"""Use the gateway from an app. Start gateway.py first. No packages needed."""
import json, urllib.request

body = {"model": "qwen-free", "messages": [{"role": "user", "content": "Explain Python generators in two sentences."}]}
req = urllib.request.Request("http://127.0.0.1:8788/v1/chat/completions",
                             json.dumps(body).encode(), {"Content-Type": "application/json"})
with urllib.request.urlopen(req) as r:
    print(f"[{r.headers['X-Provider']}]", json.load(r)["choices"][0]["message"]["content"])
