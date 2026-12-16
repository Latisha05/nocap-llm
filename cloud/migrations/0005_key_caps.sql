-- Per-key caps, so one app cannot use the whole free allowance. NULL means no cap of the key's own.
-- max_tokens: the most tokens one answer may use. allowance_pct: the share of the day's free Cloudflare allowance the key may use.
ALTER TABLE keys ADD COLUMN max_tokens INTEGER;
ALTER TABLE keys ADD COLUMN allowance_pct INTEGER;
