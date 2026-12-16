## Connect

| Setting | Value |
|---|---|
| Base URL | `{{BASE}}` |
| Model | `qwen-free` or `fast-free` |
| API key | `cf_live_...` |

Works with any app that accepts a custom OpenAI address, including n8n. Keep keys on your server, never in website or mobile app code.

## Models and keys

| Name | Use |
|---|---|
| `qwen-free` | Qwen. Better answers |
| `fast-free` | Gemma first. Simple jobs, uses far less allowance |
| `cf_live_...` | Real apps |
| `cf_test_...` | Your own testing only. Always Qwen4 on NVIDIA |

## Python

```python
import os
from openai import OpenAI  # pip install openai

client = OpenAI(
    base_url="{{BASE}}",
    api_key=os.environ["COPPERFINCH_KEY"],
)
reply = client.chat.completions.create(
    model="qwen-free",
    messages=[{"role": "user", "content": "Hello"}],
)
print(reply.choices[0].message.content)
```

## JavaScript

```javascript
const res = await fetch("{{BASE}}/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.COPPERFINCH_KEY}`,
  },
  body: JSON.stringify({
    model: "qwen-free",
    messages: [{ role: "user", content: "Hello" }],
  }),
});
if (!res.ok) throw new Error(await res.text());
const data = await res.json();
console.log(data.choices[0].message.content);
```

## POST /v1/chat/completions

Send `Authorization: Bearer YOUR_KEY` and a JSON body.

| Field | Details |
|---|---|
| `messages` | Required. List of `role` and `content` |
| `model` | `qwen-free` (default) or `fast-free`. Any other name gets a 400 |
| `stream` | `true` sends the answer piece by piece |
| `max_tokens` | A positive whole number. Default 4096, maximum 8192 |
| `temperature` | Default 0.2 |
| `tools` | OpenAI tool format |

Also accepted: `top_p`, `stop`, `seed`, `presence_penalty`, `frequency_penalty`, `response_format`, `tool_choice`. Other fields are ignored.

### Response

```json
{
  "model": "@cf/qwen/qwen3.8-27b",
  "choices": [{
    "message": { "role": "assistant", "content": "Hello!" },
    "finish_reason": "stop"
  }],
  "usage": { "prompt_tokens": 9, "completion_tokens": 12 }
}
```

The `X-Model` and `X-Provider` headers say what answered.

## Streaming

```python
stream = client.chat.completions.create(
    model="qwen-free",
    messages=[{"role": "user", "content": "Tell me a story"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="")
```

Each event is a `data:` line. Token counts arrive near the end, and the last line is `data: [DONE]`.

## GET /v1/models

```bash
curl {{BASE}}/models -H "Authorization: Bearer YOUR_KEY"
```

```json
{ "object": "list", "data": [{ "id": "qwen-free" }, { "id": "fast-free" }] }
```

## Errors

| Status | Code | Meaning |
|---|---|---|
| 400 | `bad_request`, `rejected` | The request is not valid |
| 401 | `invalid_api_key` | Key is missing, wrong or revoked |
| 413 | `too_large` | Over 2 MB, or too much text for the available providers |
| 429 | `rate_limit` | The key's per-minute limit |
| 429 | `daily_limit` | The key's daily limit. Resets at 00:00 UTC. Requests no provider answered do not count |
| 429 | `quota` | Today's free AI allowance is used up, or too little is left for this request. Resets at 00:00 UTC |
| 429 | `busy` | Too many requests are running at once |
| 429 | `provider_rate_limit` | The AI provider is limiting requests |
| 502 | `upstream` | No provider answered. Try again |
| 503 | `not_configured` | No provider key is saved |
| 503 | `provider_key` | A saved provider key cannot be read. Save it again in the dashboard |

```json
{ "error": { "message": "...", "type": "copperfinch_error", "code": "rate_limit" } }
```

For every 429, wait the number of seconds in the `Retry-After` header.
