# nocap-llm

Free Qwen4 on your PC through one local address. The model runs on NVIDIA's servers, so the local
gateway uses about 50 MB of RAM. Last tested 16 December 2026.

This file covers the local Windows gateway. For real apps and your own API keys, see [cloud/](cloud/README.md).

## Install

```
git clone https://github.com/latisha05/nocap-llm.git
cd nocap-llm
powershell -ExecutionPolicy Bypass -File install.ps1
```

Then add a key with `ai ui`. It needs Windows and Python 3.12 or later.

## Use it

| Where | How |
|---|---|
| Dashboard | `ai ui`, or open <http://127.0.0.1:8788/>: live chat, status, speed tests, keys, app guide |
| Any terminal | `ai "question"`, or `ai` alone to chat |
| With a file | `type file.txt \| ai "summarise this"` |
| Coding | `opencode` or `qwen` in any folder |
| Other apps | Base URL `http://127.0.0.1:8788/v1`, model `qwen-free`, any text as API key |
| Is it working? | `ai status`. Log: `%USERPROFILE%\.qwen-free\gateway.log` |

It starts within a minute of logging in to Windows. Manage keys on the dashboard's Keys tab.
They are stored in `%USERPROFILE%\.qwen-free\.env`, never in this repository.

- Update after editing files here: `powershell -ExecutionPolicy Bypass -File install.ps1`
- Remove auto-start and `ai`: the same command with `-Uninstall`
- Undo tool defaults: restore the `.backup-*` files in `~/.config/opencode` and `~/.qwen`

## How it works

```
ai / opencode / qwen / your app / dashboard
        |  http://127.0.0.1:8788/v1  (OpenAI format)
        v
gateway.py on your PC: adds your key, paces requests, retries, switches provider
        |  https
        v
NVIDIA (Qwen4) -> ModelScope -> Groq -> Cloudflare -> NVIDIA backup (Nemotron)
```

| File | Purpose |
|---|---|
| `gateway.py` | Server, failover, supervisor, dashboard API |
| `dashboard.html` | Dashboard page |
| `APPS.md` | Guide for other apps, also shown in the dashboard |
| `providers.json` | Providers and order |
| `ai.py` | The `ai` command |
| `install.ps1`, `configure_tools.py` | Install, update, uninstall |

Security: the server listens on your PC only, refuses requests from other web pages, and never sends
saved keys to the dashboard (only their last 4 characters). Prompts are not logged.

## How it stays up

| Problem | What happens | Tested |
|---|---|---|
| Gateway crashes | Supervisor restarts it | 4 kills, about 1.5 s each |
| Supervisor dies too | Windows restarts it within a minute, or `ai` does at once | `ai` answered in 3.8 s |
| Too many requests | Paced to 38/min, short limits are waited out | 60 rapid requests: 60 correct (4 without pacing) |
| Qwen is down | Nemotron 3.5 Super (free, same key) answers, and `ai` says so | Simulated |
| NVIDIA is down, or no internet | Fails. A Groq or Cloudflare key covers the NVIDIA case | No |

## Measured quality (Qwen4-35B-A3B)

- First token in 0.3 s, about 180 to 195 tokens/s. A 74,000-token prompt took 2.3 s.
- 9 questions about fake or unknowable things: it refused to make up an answer to all 9.
  This is a small test and it can still be wrong. With default settings it gave a quote that looks
  invented, so `ai` uses strict accuracy instructions and the gateway defaults to temperature 0.2.

## Strata, Basalt and DFlash

Strata and Basalt run Qwen4 on your own hardware. DFlash is a speed technique (Basalt includes it)
and does not reduce hallucination. Basalt's 8 GB-card Qwen4 pack is a 24.7 GiB file and needs about
11.5 to 13.6 GiB of RAM, so this project uses hosted free tiers instead.

## What works

"Coding agent" matters because agents send large prompts. Measured for a plain "say hi":
opencode about 12,000 tokens, Qwen Code about 35,000 (it loads your extensions' tools).

| Provider | Qwen model | Free allowance | Coding agent? | Evidence |
|---|---|---|---|---|
| NVIDIA NIM | Qwen4-35B-A3B | Up to 40 requests/min, 10,000/day | Yes | Limits on NVIDIA's model page. Model in live catalog. Prototyping only, not production |
| ModelScope | Qwen3.8-27B, Qwen3.5-397B, others | About 2,000/day, 500 per model | Yes | Models in live catalog. Limits from third parties. Needs Alibaba Cloud binding and ID checks |
| Alibaba Model Studio | qwen3.8-max and others | Trial quota, then **billed** unless "Free Quota Only" is on | Not used here | Official docs |
| Cloudflare Workers AI | Qwen3-30B-A3B, Qwen3.8-27B | 10,000 neurons/day: about 2.1M input tokens on the 30B, 0.24M on the 27B | opencode only, lightly | Official pricing |
| Groq | Qwen3.8-27B | 10/min, 100/day, 8,000 tokens/min | No, prompts exceed the limit | Official limits page |

NVIDIA is tested and in use. The others are configured but were not called during testing.

## What no longer works

| Method | Status |
|---|---|
| Qwen Code free login | Ended 15 April 2026 |
| OpenRouter `:free` Qwen | None in the live catalog (48 Qwen models, all paid) |
| OVHcloud without a key | Docs say 2 requests/min. Actual: **1 call per model**, then 429 until about 1 January |
| Hugging Face Inference Providers | Free accounts get no credits |
| Cerebras | $5 trial, 30 days, payment method required |
| LLM7 | Qwen returned 401 without a key |
| AI Horde (community GPUs) | No Qwen workers online when checked |
| OpenCode Zen | Its free list has no Qwen chat model |

## What to avoid

- **chat.qwen.ai proxies** (Qwen2API, qwenproxy and similar). They replay your web login or get past
  bot checks, so they break often and risk your account. The most popular one had open reports of
  401 login failures. You would also hand them your session token.
- **Shared or leaked keys and "free" resellers.** The keys may be stolen, and the operator can read every prompt.
- **Colab or Kaggle as an API server.** Colab's FAQ disallows web services unrelated to interactive
  compute, and on free runtimes SSH-style remote control and bypassing the notebook. Reports on Kaggle conflict.
- **Multiple accounts** to multiply quotas.

Any free host may log prompts. Do not send client data, credentials or private findings.

## Changing providers

`providers.json` is tried top to bottom. A provider without its key is skipped.

- `rpm`: space requests out to this many per minute.
- `max_input`: skip this provider for larger requests (rough token estimate).
- `max_output`: cap on the requested output tokens.

Order: NVIDIA, ModelScope, Groq, Cloudflare, then the non-Qwen backup.
Tests: `python -m unittest`

## Sources

- [NVIDIA model page](https://build.nvidia.com/qwen/qwen4-35b-a3b), [NVIDIA NIM FAQ](https://docs.api.nvidia.com/nim/docs/product)
- [Groq limits](https://console.groq.com/docs/rate-limits)
- [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [Alibaba free quota](https://www.alibabacloud.com/help/en/model-studio/new-free-quota)
- [Hugging Face pricing](https://huggingface.co/docs/inference-providers/pricing)
- [Cerebras limits](https://inference-docs.cerebras.ai/support/rate-limits)
- [OVHcloud limits](https://help.ovhcloud.com/csm/en-public-cloud-ai-endpoints-capabilities?id=kb_article_view)
- [Qwen Code shutdown](https://github.com/QwenLM/qwen-code/issues/3203)
- [ModelScope limits, third party](https://free-llm.com/provider/modelscope)
- [Basalt Qwen4 docs](https://github.com/jesdga95/basalt/blob/main/docs/models/qwen4-35b-a3b.md), [Strata](https://github.com/Niko1221/Strata), [DFlash paper](https://arxiv.org/abs/2602.06036)
- [Qwen2API](https://github.com/rfym21/Qwen2API), [Colab FAQ](https://research.google.com/colaboratory/faq.html)
- [Free LLM API list](https://github.com/mnfst/awesome-free-llm-apis)
