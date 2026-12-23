-- A product discount is independent of whether it is advertised. Historical rows are retained.
CREATE TABLE product_discounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL CHECK (price_cents >= 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  stopped_at timestamptz,
  hide_ad_after boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX product_discounts_product ON product_discounts (product_id, starts_at, ends_at);
CREATE TRIGGER product_discounts_set_updated_at BEFORE UPDATE ON product_discounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
