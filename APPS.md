# Use it in other apps

Any app that lets you set a custom OpenAI address works. Give it these three values:

| Setting | Value |
|---|---|
| Base URL | `http://127.0.0.1:8788/v1` |
| Model | `qwen-free` |
| API key | Any text, such as `local` |

Your real keys stay in the gateway. Never paste them into other apps.

## Terminal

```powershell
ai "explain this error: ECONNREFUSED"
```

```powershell
Get-Content notes.txt | ai "summarise this"
```

## Python

Install the library with `pip install openai`.

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8788/v1", api_key="local")
reply = client.chat.completions.create(
    model="qwen-free",
    messages=[{"role": "user", "content": "Write a haiku about rain"}],
)
print(reply.choices[0].message.content)
```

## JavaScript (Node)

No library needed.

```javascript
const res = await fetch("http://127.0.0.1:8788/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "qwen-free",
    messages: [{ role: "user", content: "Write a haiku about rain" }],
  }),
});
const data = await res.json();
console.log(data.choices[0].message.content);
```

## PowerShell

```powershell
$body = @{ model = "qwen-free"; messages = @(@{ role = "user"; content = "Say hello" }) } | ConvertTo-Json -Depth 5
(Invoke-RestMethod http://127.0.0.1:8788/v1/chat/completions -Method Post -Body $body -ContentType "application/json").choices[0].message.content
```

## Coding tools

- **opencode** and **Qwen Code** are already set up. Run `opencode` or `qwen` in any folder.
- **VS Code extensions** such as Cline or Continue: choose the "OpenAI Compatible" provider, then enter the three values above.

## Websites you build

Call the gateway from your server code, not from code running in the browser. Requests from web pages are refused, so that a random site cannot spend your quota.

## Good to know

- **This PC only.** Phones, other computers, cloud services and Docker containers cannot reach it.
- **Busy periods.** Requests are spaced to 38 a minute. Extra ones wait in line, so set your app's timeout to 120 seconds or more.
- **Which model answered?** Read the `X-Model` response header. If Qwen is down, a free NVIDIA model answers instead.
- **Fewer made-up answers.** The gateway uses temperature 0.2 unless your app sets its own. Tell the model to say when it is unsure, and check important facts.
- **Supported:** chat, streaming and tool calls through `/v1/chat/completions`. Not supported: embeddings, image generation and the Responses API.
- **Privacy.** Prompts go to the provider's servers. Leave out passwords and client data.

## Fix problems

| You see | Do this |
|---|---|
| Connection refused | Run `ai status`. It starts the gateway if it is stopped. |
| `All providers failed` with `401` or `403` | The key was rejected. Replace it on the Keys tab. |
| `All providers failed` with `429` | The free limit was reached. Wait, or add another free key. |
| `no provider configured` | Add a key on the Keys tab. |
| `only local programs and the dashboard` | A web page called it directly. Call it from your server code. |
