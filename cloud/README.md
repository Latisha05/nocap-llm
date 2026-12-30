<h1 align="center">nocap-llm Cloud</h1>

<p align="center">
  <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers">
  <img src="https://img.shields.io/badge/database-D1-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="D1">
  <img src="https://img.shields.io/badge/node-22.5%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node 22.5+">
  <img src="https://img.shields.io/badge/tests-52%20passing-2ea44f?style=flat-square" alt="52 tests passing">
</p>

<p align="center">
  The nocap-llm gateway as a Cloudflare Worker.<br>
  It gives out its own API keys and sends requests to free Qwen models, with no PC needed.
</p>

---

## Architecture

```mermaid
flowchart LR
    App["Your app<br/>cf_live_ key"] --> W{{Cloudflare Worker}}
    Dash[Dashboard] --> W
    W --> CF[Workers AI<br/>Qwen / Gemma]
    W --> NV[NVIDIA NIM<br/>Qwen4]
    CF -.-> OR["OpenRouter<br/>optional, paid"]
    NV -.-> OR
    W --- DB[(D1)]
```

It only falls back after a 429, a 5xx, an error sent as HTTP 200, or no answer. Any other error is returned straight away, so paid credit is never spent by accident.

| Key type | Routes to |
|---|---|
| `cf_live_…` | `qwen-free`, `fast-free` (Workers AI) or `qwen4-free` (NVIDIA), then OpenRouter if configured |
| `cf_test_…` | NVIDIA Qwen4 only, as its free terms allow testing only |

## Requirements

| | Required | Notes |
|---|---|---|
| **Cloudflare account** | Free plan | Stay on Workers Free so you can't be billed |
| **Node.js** | 22.5 or later | Node 24 recommended. The tests use `node:sqlite` |
| **Wrangler** | Installed by `npm install` | Uses its own login for this project |
| **Optional** | NVIDIA NIM key | Enables `qwen4-free` and test keys |
| **Optional** | OpenRouter key | Paid fallback. Off unless you add it |
| **Optional** | Tavily key | Web search, 1,000/month free. Works without a key at lower limits |
| **Optional** | GitHub CLI | Only for auto-deploy |

## Features

| Feature | Details |
|---|---|
| API keys | Your own keys, stored only as hashes, each with its own limits |
| Dashboard | Chat, usage, providers and key management |
| Memory | Short facts about you, encrypted, can be edited or turned off |
| Web search | Top 5 Tavily results, with sources linked |
| Bots | A saved prompt and knowledge base per client, to test before going live |
| Cost guard | Stops at 9,500 neurons/day, under the Workers AI free limit |

## Deployment

```bash
cd cloud
npm install
npm run setup                        # create the dashboard login and MASTER_KEY
npm run login                        # Wrangler login for this project
npm run wrangler d1 create nocap-llm # copy the ID into wrangler.jsonc
npm run deploy                       # test, migrate and publish
npm run wrangler secret bulk ~/.copperfinch/cloud.env
```

To run it locally: `npm run wrangler d1 migrations apply DB --local`, then `npm run dev`.

<details>
<summary><b>Automatic deployment from GitHub</b></summary>
<br>

1. In Cloudflare, create an API token from the **Edit Cloudflare Workers** template and add **Account · D1 · Edit**.
2. `gh secret set CLOUDFLARE_API_TOKEN --repo <your-username>/<your-repo>`
3. `gh workflow run Deploy --repo <your-username>/<your-repo>`

From then on, every push to `main` is tested and deployed. Delete the secret to turn this off.

</details>

## Security

- App keys are stored only as hashes. Provider keys and memory are encrypted with the `MASTER_KEY` Worker secret.
- Login allows 5 attempts per network every 15 minutes. Cookies are HttpOnly and SameSite=Strict, and sessions last up to 7 days.
- Limits are enforced in single atomic database updates.
- Prompts and answers are not stored. Request logs keep only timings, status codes and fixed error labels.

---

<p align="center"><sub><a href="../README.md">Back to nocap-llm</a></sub></p>
