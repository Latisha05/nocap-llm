-- Test bots: a saved system prompt + knowledge base per client, to try in the dashboard before wiring WhatsApp.
-- Prompts and knowledge are client business info, not secrets, so they are stored as plain text (unlike provider keys and memory).
CREATE TABLE bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  knowledge TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT 'qwen-free',
  max_tokens INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL);
-- Key -3 meters bot testing, so it does not use up the dashboard chat's own limit. It has no usable secret.
INSERT INTO keys (id, name, kind, hash, ends, daily_limit, per_minute, created_at) VALUES (-3, 'Bot test', 'live', 'none-bottest', '', 200, 10, 0);
