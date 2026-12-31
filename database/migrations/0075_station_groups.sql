-- 0.44.0 — station groups: a managed, priced grouping of PCs (e.g. "Fixed", "VIP").
-- The free-text `stations.zone` is replaced by a proper entity; existing zones are migrated into
-- groups automatically. Pricing rules and packages can target a group as well as a single PC.
-- A rule can also use a price ladder: fixed totals at breakpoints (6 min → 0.10, 15 min → 0.25…).
CREATE TABLE station_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  normalized  text NOT NULL UNIQUE,                 -- lower(trim(name)) — dedups names
  color       text NOT NULL DEFAULT '#f59e0b',      -- hex shown on the map pin and filter
  icon        text NOT NULL DEFAULT 'tag' CHECK (icon IN ('tag', 'vip', 'star', 'lock', 'gamepad')),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER station_groups_set_updated_at BEFORE UPDATE ON station_groups
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE stations
  ADD COLUMN group_id uuid REFERENCES station_groups(id) ON DELETE SET NULL;

-- Migrate the free-text zones into groups (dedup case-insensitively, keep the first spelling).
INSERT INTO station_groups (name, normalized, color, sort_order)
SELECT name, normalized, '#f59e0b', 0
  FROM (
    SELECT DISTINCT ON (lower(trim(zone)))
           trim(zone) AS name, lower(trim(zone)) AS normalized, created_at
      FROM stations
     WHERE zone IS NOT NULL AND trim(zone) <> ''
     ORDER BY lower(trim(zone)), created_at
  ) AS legacy;

UPDATE stations s
   SET group_id = g.id
  FROM station_groups g
 WHERE lower(trim(s.zone)) = g.normalized;

-- Pricing: a rule/package can target a group instead of (or in addition to) a single PC.
ALTER TABLE pricing_rules
  ADD COLUMN group_id uuid REFERENCES station_groups(id) ON DELETE SET NULL,
  ADD COLUMN rate_mode text NOT NULL DEFAULT 'flat' CHECK (rate_mode IN ('flat', 'ladder'));
ALTER TABLE gaming_packages
  ADD COLUMN group_id uuid REFERENCES station_groups(id) ON DELETE SET NULL;

-- The ladder: cumulative price points. `up_to_minutes` is an inclusive breakpoint; the price is
-- the TOTAL bill for that many (or fewer) minutes. Beyond the last breakpoint, the rule's hourly
-- rate is added per extra minute on top of the last breakpoint's total.
CREATE TABLE pricing_tiers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id        uuid NOT NULL REFERENCES pricing_rules(id) ON DELETE CASCADE,
  up_to_minutes  integer NOT NULL CHECK (up_to_minutes BETWEEN 1 AND 1440),
  price_cents    integer NOT NULL CHECK (price_cents >= 0),
  UNIQUE (rule_id, up_to_minutes)
);
CREATE INDEX pricing_tiers_rule_idx ON pricing_tiers (rule_id);
