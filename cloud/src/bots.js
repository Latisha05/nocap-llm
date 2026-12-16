/** Test bots: a saved system prompt + knowledge base per client, assembled into the messages the model sees.
 * The same assembly (botMessages) is what a real WhatsApp bot should send, so the dashboard test matches production. */

export const MAX_NAME = 60, MAX_PROMPT = 6000, MAX_KNOWLEDGE = 40000;
export const BOT_MODELS = ["qwen-free", "fast-free", "qwen4-free"];
const COLUMNS = "id, name, system_prompt, knowledge, model, max_tokens, created_at, updated_at";

/** Grounding rules wrapped around the knowledge base, so the model answers from it and does not invent.
 * This is the single biggest guard against the made-up facts seen in bot testing (e.g. an invented mileage). */
const GROUND = "Use only the information below and the conversation to answer. If something is not covered here — a price, "
  + "stock, availability, a specification, a figure, a date — say you do not have that detail and offer to connect the "
  + "customer to a person. Never guess or invent prices, stock, specifications, names, numbers or links.";

/** The system message a bot sends: its own instructions first, then its knowledge base under the grounding rules. */
export function botSystem(bot) {
  const prompt = (bot.system_prompt || "").trim(), knowledge = (bot.knowledge || "").trim(), parts = [];
  if (prompt) parts.push(prompt);
  if (knowledge) parts.push(GROUND + "\n\n# Knowledge base\n" + knowledge);
  return parts.join("\n\n");
}

/** [system?, ...conversation] — the messages a test (or a real bot) sends for this bot. The stored prompt and
 * knowledge are authoritative; the caller supplies only the running conversation. */
export function botMessages(bot, conversation) {
  const system = botSystem(bot);
  return system ? [{ role: "system", content: system }, ...conversation] : [...conversation];
}

export const listBots = env => env.DB.prepare(`SELECT ${COLUMNS} FROM bots ORDER BY id`).all().then(r => r.results);
export const getBot = (env, id) => env.DB.prepare(`SELECT ${COLUMNS} FROM bots WHERE id = ?`).bind(id).first();

export async function createBot(env, name) {
  const now = Date.now();
  const row = await env.DB.prepare("INSERT INTO bots (name, model, max_tokens, created_at, updated_at) VALUES (?, 'qwen-free', 1024, ?, ?) RETURNING id")
    .bind(name, now, now).first();
  return row.id;
}

export function updateBot(env, id, f) {
  return env.DB.prepare("UPDATE bots SET name = ?, system_prompt = ?, knowledge = ?, model = ?, max_tokens = ?, updated_at = ? WHERE id = ?")
    .bind(f.name, f.system_prompt, f.knowledge, f.model, f.max_tokens, Date.now(), id).run();
}

export const deleteBot = (env, id) => env.DB.prepare("DELETE FROM bots WHERE id = ?").bind(id).run();
