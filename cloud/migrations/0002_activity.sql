-- More detail for the dashboard. Still no prompts or answers.
ALTER TABLE keys ADD COLUMN last_used_at INTEGER;
ALTER TABLE log ADD COLUMN tokens_in INTEGER;
ALTER TABLE log ADD COLUMN status INTEGER;
