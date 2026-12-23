-- Preserve the agreed snapshot and, separately, the price actually charged when the order is paid.
ALTER TABLE station_order_items
  ADD COLUMN paid_unit_price_cents bigint CHECK (paid_unit_price_cents >= 0),
  ADD COLUMN paid_line_total_cents bigint CHECK (paid_line_total_cents >= 0);
