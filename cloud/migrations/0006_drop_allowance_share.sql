-- The per-key share of the free allowance was removed: keys are limited by requests a day, per minute and max tokens.
ALTER TABLE keys DROP COLUMN allowance_pct;
