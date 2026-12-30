<p align="center">
  <img src="assets/banner.svg" alt="nocap-llm" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.12%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.12+">
  <img src="https://img.shields.io/badge/platform-Windows-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows">
  <img src="https://img.shields.io/badge/API-OpenAI%20compatible-111111?style=flat-square" alt="OpenAI compatible">
  <img src="https://img.shields.io/badge/dependencies-none-2ea44f?style=flat-square" alt="No dependencies">
  <img src="https://img.shields.io/badge/cost-free-2ea44f?style=flat-square" alt="Free">
</p>

<p align="center">
  A local, OpenAI-compatible gateway that sends requests to free hosted LLM tiers<br>
  and moves to the next provider when one hits a limit or goes down.
</p>

---

## Overview

nocap-llm runs a small Python server on `127.0.0.1:8788`. Any OpenAI-compatible tool can use it, such as the CLI, coding agents, your own scripts or the built-in dashboard. The server adds your provider key, paces requests to stay under free-tier limits, retries, and fails over across providers.

```mermaid
flowchart LR
    subgraph Clients
        A[ai CLI]
        B[opencode / Qwen Code]
        C[Your app]
        D[Dashboard]
    end
    G{{"gateway.py<br/>127.0.0.1:8788/v1"}}
    A & B & C & D --> G
    G --> N[NVIDIA NIM<br/>Qwen4-35B]
    G -.-> M[ModelScope]
    G -.-> Q[Groq]
    G -.-> CF[Cloudflare]
    G -.-> BK[Nemotron backup]
```

## Requirements

| | Required | Notes |
|---|---|---|
| **OS** | Windows 10 or 11 | Auto-start uses Task Scheduler |
| **Python** | 3.12 or later, on `PATH` | Standard library only, no `pip install` needed |
| **API key** | One free provider key | [NVIDIA NIM](https://build.nvidia.com) is recommended and is the only provider tested end to end |
| **Optional** | ModelScope, Groq or Cloudflare keys | Extra failover capacity |
| **Optional** | [opencode](https://opencode.ai) or Qwen Code | Set up automatically for coding |
| **Optional** | [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) | Only for remote access through a tunnel |

## Installation

```powershell
git clone https://github.com/latisha05/nocap-llm.git
cd nocap-llm
powershell -ExecutionPolicy Bypass -File install.ps1
ai ui
```

The installer copies the gateway to `%USERPROFILE%\.qwen-free`, adds the `ai` command to your `PATH`, and registers a Task Scheduler entry so it starts when you log in. Add your key on the dashboard's **Keys** tab. To remove it, run the same script with `-Uninstall`.

## Usage

| Task | Command |
|---|---|
| Ask a question | `ai "question"` |
| Interactive chat | `ai` |
| Pipe a file | `type file.txt \| ai "summarise this"` |
| Open the dashboard | `ai ui` |
| Check health | `ai status` |
| Any OpenAI client | Base URL `http://127.0.0.1:8788/v1`, model `qwen-free`, any API key |

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8788/v1", api_key="local")
print(client.chat.completions.create(model="qwen-free", messages=[{"role": "user", "content": "Hi"}]).choices[0].message.content)
```

## Performance

Measured with Qwen4-35B-A3B on NVIDIA NIM.

| Metric | Result |
|---|---|
| Time to first token | 0.3 s |
| Throughput | 180–195 tokens/s |
| 74k-token prompt | 2.3 s |
| Local memory | ~50 MB |
| Recovery after a crash | ~1.5 s |

## Reliability

| Failure | Handling |
|---|---|
| Gateway process crashes | A supervisor restarts it |
| Supervisor stops | Task Scheduler restarts it within a minute |
| Rate limits | Requests are paced to 38/min and short limits are waited out |
| Primary model unavailable | Falls back to the next provider, then to Nemotron |

## Providers

| Provider | Model | Free tier |
|---|---|---|
| NVIDIA NIM | Qwen4-35B-A3B | 40 req/min, 10k/day |
| ModelScope | Qwen3.8-27B and others | ~2k/day |
| Cloudflare Workers AI | Qwen3-30B-A3B | 10k neurons/day |
| Groq | Qwen3.8-27B | 100 req/day |

Order and limits are set in [`providers.json`](providers.json). Providers without a key are skipped.

## Security

- It listens on localhost only and refuses requests from other web pages.
- Keys are stored in `%USERPROFILE%\.qwen-free\.env`, outside the repository. The dashboard only ever shows the last 4 characters.
- Prompts are not logged.
- **Tunnel access (optional):** set `GATEWAY_SECRET` in `.env`. Requests coming through the tunnel must send it as `X-Gateway-Secret` and can only reach `/v1/`.

<details>
<summary><b>Notes on free tiers</b></summary>
<br>

- No longer free: Qwen Code login (ended April 2026), OpenRouter `:free` Qwen, Hugging Face free credits.
- Avoid chat.qwen.ai proxies, shared keys, Colab-as-API and multiple accounts. They're fragile, risky or break the provider's terms.
- Free hosts may log prompts, so don't send client data or credentials.

</details>

## Cloud version

A serverless version for Cloudflare Workers that gives out its own API keys and needs no PC. See [cloud/README.md](cloud/README.md).

## Development

```powershell
python -m unittest          # gateway tests
cd cloud; npm test          # Worker tests (Node 22.5+)
```
