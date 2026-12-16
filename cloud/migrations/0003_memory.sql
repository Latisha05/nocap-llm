-- Short facts about the owner, for the dashboard chat only. The text is encrypted with MASTER_KEY, like provider keys.
CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, fact TEXT NOT NULL, learned INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Key -1 meters learning, so it does not use up the dashboard chat's own limit. It has no usable secret.
INSERT INTO keys (id, name, kind, hash, ends, daily_limit, per_minute, created_at) VALUES (-1, 'Memory', 'live', 'none-memory', '', 400, 20, 0);
