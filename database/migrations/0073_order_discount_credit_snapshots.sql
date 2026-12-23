-- Preserve both prices and the policy agreed when a PC order is created. Existing orders keep
-- their agreed price on every tender; their original promotion policy is unknowable.
ALTER TABLE station_order_items
  ADD COLUMN regular_unit_price_cents bigint,
  ADD COLUMN promo_allow_on_credit boolean NOT NULL DEFAULT true;

UPDATE station_order_items SET regular_unit_price_cents = unit_price_cents;
ALTER TABLE station_order_items ALTER COLUMN regular_unit_price_cents SET NOT NULL;
ALTER TABLE station_order_items ADD CONSTRAINT station_order_items_regular_price_nonnegative
  CHECK (regular_unit_price_cents >= 0);
