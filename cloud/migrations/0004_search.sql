-- Key -2 meters web searches from the dashboard chat. Tavily's free plan gives 1,000 a month, so allow 40 a day. It has no usable secret.
INSERT INTO keys (id, name, kind, hash, ends, daily_limit, per_minute, created_at) VALUES (-2, 'Web search', 'live', 'none-search', '', 40, 10, 0);
