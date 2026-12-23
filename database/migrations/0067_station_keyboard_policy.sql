-- Per-station physical keyboard restrictions survive restarts and are included in backups.
ALTER TABLE stations ADD COLUMN keyboard_policy jsonb NOT NULL DEFAULT '{"rules":[]}'::jsonb;
