<p align="center">
  <img src="../assets/banner.svg" alt="nocap-llm" width="100%">
</p>

<h1 align="center">☁️ nocap-llm Cloud</h1>

<p align="center">
  <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Cloudflare Workers">
  <img src="https://img.shields.io/badge/D1-SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="D1">
  <img src="https://img.shields.io/badge/plan-Workers%20Free-a6ff00?style=for-the-badge" alt="Workers Free">
  <img src="https://img.shields.io/badge/tests-52%20passing-00e5ff?style=for-the-badge" alt="52 tests">
</p>

<p align="center">
  <b>The same gateway with no PC needed.</b><br>
  It runs on a Cloudflare Worker, gives out your own <code>cf_live_…</code> API keys, and sends requests to free Qwen.
</p>

---

## 🧠 How it works

```mermaid
flowchart LR
    App["your app<br/>cf_live_… key"] --> W{{"Cloudflare Worker"}}
    Dash["dashboard"] --> W
    W -->|qwen-free| CF["Cloudflare Qwen"]
    W -->|fast-free| GM["Cloudflare Gemma"]
    W -->|qwen4-free| NV["NVIDIA Qwen4"]
    CF -.->|fallback| OR["OpenRouter<br/>(paid, optional)"]
    GM -.-> OR
    NV -.-> OR
    W --- DB[("D1 database")]
```

It only falls back on a 429, a 5xx or a timeout. Any other error comes back straight away, so it never spends paid credit by accident.

| Key | Routes to |
|---|---|
| `cf_live_…` | `qwen-free` · `fast-free` · `qwen4-free`, then OpenRouter if you add a key |
| `cf_test_…` | NVIDIA Qwen4 only (its free terms allow testing only) |

## ✨ Features

| | |
|---|---|
| 🔑 **Your own API keys** | stored only as hashes, each with its own limits |
| 💬 **Dashboard chat** | live chat, usage, providers, keys |
| 🧠 **Memory** | short facts about you, encrypted, can be edited or turned off |
| 🌐 **Web search** | Tavily top 5 results with links (1,000/month free with a key) |
| 🤖 **Bots** | saved prompt + knowledge base per client, to test before going live |
| 💸 **Can't bill you** | stops at 9,500 neurons/day on the Workers Free plan |

## ⚡ Deploy

```bash
cd cloud
npm install
npm run setup                       # dashboard login, saved to ~/.copperfinch/cloud.env
npm run login                       # Wrangler login for this project only
npm run wrangler d1 create nocap-llm   # paste the ID into wrangler.jsonc
npm run deploy
npm run wrangler secret bulk ~/.copperfinch/cloud.env
```

Run it locally with `npm run wrangler d1 migrations apply DB --local`, then `npm run dev`.

<details>
<summary><b>🔁 Auto-deploy from GitHub</b></summary>

1. Cloudflare dashboard → My Profile → API Tokens → **Edit Cloudflare Workers** template. Add **Account · D1 · Edit**.
2. `gh secret set CLOUDFLARE_API_TOKEN --repo <your-username>/<your-repo>`
3. `gh workflow run Deploy --repo <your-username>/<your-repo>`

After that, every push to `main` is tested and deployed. Delete the secret to stop.

</details>

<details>
<summary><b>🛡️ Security</b></summary>

- App keys are stored only as hashes. Provider keys and memory are encrypted with the `MASTER_KEY` Worker secret.
- Login allows 5 tries per 15 minutes per network. Cookies are HttpOnly and SameSite=Strict. Sessions last up to 7 days.
- Limits are counted in single database updates, so parallel requests can't get around them.
- Prompts and answers aren't stored. Logs keep timings, status codes and fixed error labels only.

</details>

---

<p align="center"><sub><code>npm test</code> covers login, keys, limits, routing, encryption, failover and bots · <a href="../README.md">← back to nocap-llm</a></sub></p>
