# nocap-llm Cloud

The gateway without a PC: a Cloudflare Worker that issues your own API keys and sends requests to Qwen.

| Key | Goes to |
|---|---|
| `cf_live_...` | Cloudflare Qwen (`qwen-free`) or Gemma (`fast-free`), then OpenRouter (paid, only if you add a key). `qwen4-free` tries NVIDIA first, then OpenRouter |
| `cf_test_...` | NVIDIA Qwen4 only, because its free terms allow testing only |

The next provider is tried only after a rate limit (429), a server error (5xx), an error sent as HTTP 200 or no answer. Any other error, such as a 400,
is returned at once and never spends paid credit.

Deploys to `https://<your-worker>.<your-subdomain>.workers.dev`. Every push to `main` is tested and published by GitHub
(`.github/workflows/deploy.yml`). `npm run deploy` in this folder still publishes from the PC.

## Set up

Run these in this folder. Wrangler uses its own login here (`~/.copperfinch/config`), separate from
any other Cloudflare account on the PC.

1. `npm install`
2. `npm run setup` creates the dashboard login. Secrets go to `~/.copperfinch/cloud.env`, not this repository.
3. `npm run login`, then approve it in the browser on the correct account.
4. `npm run wrangler d1 create nocap-llm`, then put the database ID in `wrangler.jsonc`.
5. `npm run deploy`
6. `npm run wrangler secret bulk <path to cloud.env>`

## Automatic publishing

GitHub publishes with a Cloudflare API token saved as the repository secret `CLOUDFLARE_API_TOKEN`.

1. In the Cloudflare dashboard, on your account: My Profile, API Tokens, Create Token, template "Edit Cloudflare Workers".
2. Under Permissions add Account, D1, Edit. Under Account Resources choose only your account. Zone Resources: none needed.
3. Save the token in GitHub: `gh secret set CLOUDFLARE_API_TOKEN --repo <your-username>/<your-repo>`, then paste it.
4. Run it once: `gh workflow run Deploy --repo <your-username>/<your-repo>`.

To stop automatic publishing, delete the secret or disable the Deploy workflow in GitHub, Actions.

Change the password: repeat steps 2 and 6. Existing sessions last up to 7 days.
Run locally: `npm run wrangler d1 migrations apply DB --local`, then `npm run dev`.

## Security

- App keys are stored only as hashes. Provider keys are encrypted with `MASTER_KEY`, a Worker secret.
- Login allows 5 attempts per address every 15 minutes. Sessions use HttpOnly, SameSite=Strict cookies.
- Limits are counted in single database updates, so parallel requests cannot pass them.
- Dashboard chat memory keeps short facts you state about yourself, encrypted with `MASTER_KEY`. They are sent with live dashboard
  chats only, never with app keys, test chats or `qwen4-free` (those last two use NVIDIA). `fast-free` picks the facts out after each answer, on Cloudflare only, and stops at 80%
  of the daily allowance. See, edit or turn it off in the Memory tab. Code: `src/memory.js`.
- Web search: with the chat's Web search switch on, the newest message is sent to Tavily (`src/search.js`) and the top 5
  results go to the model, with links shown under the answer. Without a key it uses Tavily's keyless mode, which is
  rate-limited with limits Tavily does not publish; a free key (Providers) gives 1,000 searches a month. Capped at 40 a day.
- Apart from those facts, prompts and answers are not stored. The last 5,000 requests keep timings, status codes and
  fixed error labels only, never a provider's own error text, which can quote the prompt.
- Stay on the Workers Free plan to rule out Cloudflare charges. The code also stops at 9,500 estimated
  neurons a day, but other Workers AI use on the account is not counted.

## Bots

The **Bots** tab stores a system prompt + knowledge base per client and test-chats it through the free Live route —
the same path a real WhatsApp bot uses — so you can tune a client's bot and watch for made-up answers before wiring
WhatsApp. No memory or web search is added to bot tests, and they are metered on their own key (`-3`). Code:
`src/bots.js`, `/api/bots*`.

`npm test` covers login, keys, limits, routing, encryption, failover and bots.
