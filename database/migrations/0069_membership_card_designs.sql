-- Optional overrides for each membership level; NULL falls back to the shop-wide design.
CREATE TABLE membership_card_designs (
  type_id uuid PRIMARY KEY REFERENCES membership_types(id) ON DELETE CASCADE,
  physical jsonb,
  phone jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
