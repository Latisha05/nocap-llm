-- The part of `neurons` booked for answers still running, to tell "allowance used up" from "too many requests at once".
ALTER TABLE usage ADD COLUMN held REAL NOT NULL DEFAULT 0;
