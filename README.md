<p align="center">
  <img src="assets/banner.svg" alt="nocap-llm: free LLMs, one local URL, no cap" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/price-%240-a6ff00?style=for-the-badge" alt="Price: $0">
  <img src="https://img.shields.io/badge/API-OpenAI%20compatible-00e5ff?style=for-the-badge" alt="OpenAI compatible">
  <img src="https://img.shields.io/badge/model-Qwen4%2035B-ff4ecd?style=for-the-badge" alt="Qwen4 35B">
  <img src="https://img.shields.io/badge/python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12+">
  <img src="https://img.shields.io/badge/Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Windows">
</p>

<p align="center">
  <b>Qwen4 for free, behind one OpenAI-style URL on your PC.</b><br>
  It switches to the next free provider when one hits a limit, so your tools keep working.
</p>

---

## ⚡ Quick start

```powershell
git clone https://github.com/latisha05/nocap-llm.git
cd nocap-llm
powershell -ExecutionPolicy Bypass -File install.ps1
ai ui   # add a free NVIDIA key, done
```

## 🧠 How it works

```mermaid
flowchart LR
    A["ai CLI"] --> G
    B["opencode / Qwen Code"] --> G
    C["your app"] --> G
    D["dashboard"] --> G
    G{{"gateway.py<br/>127.0.0.1:8788/v1"}} -->|1| N["NVIDIA · Qwen4"]
    G -.->|2| M["ModelScope"]
    G -.->|3| Q["Groq"]
    G -.->|4| CF["Cloudflare"]
    G -.->|5| B2["Nemotron backup"]
```

The gateway adds your key, paces requests and retries. If a provider returns a 429 or a server error, it moves to the next one.

## 🎮 Use it

| | |
|---|---|
| 💬 Chat | `ai "question"`, or just `ai` |
| 📄 Pipe a file | `type file.txt \| ai "summarise this"` |
| 🖥️ Dashboard | `ai ui` → chat, status, speed tests, keys |
| 🧑‍💻 Code | `opencode` or `qwen` in any folder |
| 🔌 Any app | base URL `http://127.0.0.1:8788/v1` · model `qwen-free` · any API key |

## 📊 Numbers (measured)

| | |
|---|---|
| ⏱️ First token | **0.3 s** |
| 🚀 Speed | **180–195 tok/s** |
| 📚 74k-token prompt | **2.3 s** |
| 🪶 Local RAM | **~50 MB** |
| 🔁 Crash recovery | **~1.5 s** (supervisor restart) |
| 🎯 Made-up facts | **refused 9/9** fake-question traps (small test) |

## 🛡️ Built to stay up

- **Crash?** A supervisor restarts it, and Windows restarts the supervisor.
- **Rate limited?** It paces to 38 requests/min and waits out short limits.
- **Qwen down?** Nemotron answers instead, and `ai` tells you.
- **Private:** it listens on localhost only, keys stay in `%USERPROFILE%\.qwen-free\.env`, and prompts are never logged.

## 🆓 Free providers

| Provider | Model | Free tier |
|---|---|---|
| NVIDIA NIM ✅ | Qwen4-35B-A3B | 40/min · 10k/day |
| ModelScope | Qwen3.8-27B + more | ~2k/day |
| Cloudflare | Qwen3-30B-A3B | 10k neurons/day |
| Groq | Qwen3.8-27B | 100/day |

Edit the order or limits in [`providers.json`](providers.json). Providers without a key are skipped.

<details>
<summary><b>🚫 Doesn't work anymore / avoid</b></summary>

- Qwen Code free login (ended April 2026), OpenRouter `:free` Qwen (none left), Hugging Face free credits, Cerebras (card required)
- chat.qwen.ai proxies, leaked keys, Colab-as-API, multi-accounting: they're fragile, risky or against the terms
- Any free host may log prompts, so don't send client data or credentials

</details>

## ☁️ Cloud version

| 🖥️ Local (this page) | ☁️ [Cloud](cloud/README.md) |
|---|---|
| Runs on your Windows PC | Runs on a Cloudflare Worker, so no PC is needed |
| One shared local URL | Your own `cf_live_…` API keys for real apps |
| Terminal + dashboard | Dashboard with memory, web search and bot testing |

**[→ Set up the cloud version](cloud/README.md)**

---

<p align="center"><sub>Tests: <code>python -m unittest</code> · <code>cd cloud && npm test</code></sub></p>
