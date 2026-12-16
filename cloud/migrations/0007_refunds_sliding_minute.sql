-- Requests that no provider answered are refunded, so they do not count towards a key's daily limit.
ALTER TABLE usage ADD COLUMN refunded INTEGER NOT NULL DEFAULT 0;
-- Last minute's request count, for the sliding per-minute limit.
ALTER TABLE keys ADD COLUMN prev_count INTEGER NOT NULL DEFAULT 0;
