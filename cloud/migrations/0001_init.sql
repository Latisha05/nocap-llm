-- Customer-facing keys. Only a SHA-256 hash of each key is stored.
CREATE TABLE keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('live','test')),
  hash TEXT NOT NULL UNIQUE, ends TEXT NOT NULL, daily_limit INTEGER NOT NULL, per_minute INTEGER NOT NULL,
  minute INTEGER NOT NULL DEFAULT 0, minute_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, revoked_at INTEGER);
-- Key 0 is the dashboard's own test chat. It has no usable secret.
INSERT INTO keys (id, name, kind, hash, ends, daily_limit, per_minute, created_at) VALUES (0, 'Dashboard chat', 'live', 'none', '', 200, 10, 0);
CREATE TABLE usage (
  key_id INTEGER NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, neurons REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key_id)) WITHOUT ROWID;
-- Timings and errors only. Prompts and answers are never stored.
CREATE TABLE log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, key_id INTEGER NOT NULL, provider TEXT, model TEXT,
  ok INTEGER NOT NULL, first_ms INTEGER, total_ms INTEGER, tokens_out INTEGER, note TEXT);
CREATE TABLE provider_keys (provider TEXT PRIMARY KEY, secret TEXT NOT NULL, ends TEXT NOT NULL, saved_at INTEGER NOT NULL);
CREATE TABLE sessions (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE logins (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, at INTEGER NOT NULL);
