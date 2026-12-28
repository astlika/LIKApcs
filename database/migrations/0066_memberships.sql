-- 0.42.0 — memberships: the levels the owner defines (Standard, Premium, VIP …), a card with a
-- barcode for every customer, and what a member gets: his own price for an hour at a PC, a
-- discount on products at the till, and one free internet code a day.
--
-- A level is sold at the till like anything else (a line of a sale, money in the drawer) and
-- lasts a number of days, months or years. What a level gives is read from the level at the
-- moment it is needed, so changing a level changes it for everyone who holds it.

-- "Today" of the shop (settings `locale.timezone`): a membership is valid up to and including its
-- last day there, and the free internet code is one per such day. Never fails: a time zone that
-- PostgreSQL does not know falls back to UTC.
CREATE FUNCTION shop_today() RETURNS date
LANGUAGE plpgsql STABLE AS $$
DECLARE
  tz text;
BEGIN
  SELECT value #>> '{}' INTO tz FROM settings WHERE key = 'locale.timezone';
  RETURN (now() AT TIME ZONE COALESCE(NULLIF(tz, ''), 'Europe/Belgrade'))::date;
EXCEPTION WHEN OTHERS THEN
  RETURN (now() AT TIME ZONE 'UTC')::date;
END $$;

CREATE TABLE membership_types (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                   text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  -- The colour of the level on the card and on its badge.
  color                  text NOT NULL DEFAULT '#6366f1' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  -- What the membership costs, tax included (0 = given for nothing).
  price_cents            bigint NOT NULL DEFAULT 0 CHECK (price_cents BETWEEN 0 AND 100000000),
  -- How long one payment lasts: 28 days, 1 month, 3 months, 1 year …
  duration_count         integer NOT NULL DEFAULT 1 CHECK (duration_count BETWEEN 1 AND 3660),
  duration_unit          text NOT NULL DEFAULT 'month' CHECK (duration_unit IN ('day', 'month', 'year')),
  -- An hour at a PC for a member (never more than the price everyone pays). NULL = no own price.
  pc_rate_cents_per_hour bigint CHECK (pc_rate_cents_per_hour BETWEEN 0 AND 1000000),
  -- Off the products at the till, in basis points (500 = 5 %). 0 = none.
  product_discount_bp    integer NOT NULL DEFAULT 0 CHECK (product_discount_bp BETWEEN 0 AND 10000),
  -- The internet package a member gets free: one code a day. NULL = none.
  wifi_product_id        uuid REFERENCES products(id) ON DELETE SET NULL,
  sort_order             integer NOT NULL DEFAULT 0,
  -- false = not sold any more; whoever holds it keeps it until it runs out.
  is_active              boolean NOT NULL DEFAULT true,
  created_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX membership_types_name_idx ON membership_types (lower(btrim(name)));
CREATE TRIGGER membership_types_set_updated_at BEFORE UPDATE ON membership_types
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The number on a customer's card: ten digits, "20", seven random digits and a check digit
-- (Luhn). Digits only, so a scanner types it the same on any keyboard layout, and short, so the
-- bars stay wide on a phone screen. Not the customer code: a lost card gets a new number.
CREATE FUNCTION new_customer_card_number() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  payload   text;
  total     integer;
  digit     integer;
  i         integer;
  candidate text;
BEGIN
  LOOP
    payload := '20' || lpad(floor(random() * 10000000)::bigint::text, 7, '0');
    total := 0;
    FOR i IN 1..9 LOOP
      digit := substr(payload, 10 - i, 1)::integer;   -- the i-th digit from the right
      IF i % 2 = 1 THEN
        digit := digit * 2;
        IF digit > 9 THEN
          digit := digit - 9;
        END IF;
      END IF;
      total := total + digit;
    END LOOP;
    candidate := payload || ((10 - total % 10) % 10)::text;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM customers WHERE card_number = candidate);
  END LOOP;
  RETURN candidate;
END $$;

ALTER TABLE customers
  ADD COLUMN membership_type_id uuid REFERENCES membership_types(id) ON DELETE SET NULL,
  ADD COLUMN membership_since   date,
  ADD COLUMN card_number        text;

-- The index comes before the numbers: every new number is looked up among the ones given so far,
-- and without the index each lookup reads the whole table (a shop with 20,000 customers — a list
-- imported from another program — would wait a minute at this step, one with 100,000 half an hour).
CREATE UNIQUE INDEX customers_card_number_idx ON customers (card_number);

-- Every customer there is gets a card number, one row at a time so each sees the ones before it.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT id FROM customers WHERE card_number IS NULL ORDER BY created_at, id LOOP
    UPDATE customers SET card_number = new_customer_card_number() WHERE id = r.id;
  END LOOP;
END $$;

ALTER TABLE customers
  ALTER COLUMN card_number SET DEFAULT new_customer_card_number(),
  ALTER COLUMN card_number SET NOT NULL,
  ADD CONSTRAINT customers_card_number_format CHECK (card_number ~ '^[0-9]{6,20}$');
CREATE INDEX customers_membership_type_idx ON customers (membership_type_id)
  WHERE membership_type_id IS NOT NULL;

-- Every time a customer got a level: sold at the till (`sale`) or set by hand (`manual`).
-- `customers.membership_type_id / membership_since / membership_until` say what counts now; this
-- is how it came to be. `previous` is what the customer had before the row — a refund of the
-- sale puts it back.
CREATE TABLE customer_memberships (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id        uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  membership_type_id uuid REFERENCES membership_types(id) ON DELETE SET NULL,
  type_name          text NOT NULL,                     -- as it was called then
  starts_on          date NOT NULL,
  ends_on            date,                              -- the last day; NULL = no end
  price_cents        bigint NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  source             text NOT NULL CHECK (source IN ('sale', 'manual')),
  sale_id            uuid REFERENCES sales(id) ON DELETE SET NULL,
  sale_item_id       bigint REFERENCES sale_items(id) ON DELETE SET NULL,
  previous           jsonb,
  cancelled_at       timestamptz,
  cancelled_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_memberships_dates CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX customer_memberships_customer_idx ON customer_memberships (customer_id, created_at DESC);
CREATE INDEX customer_memberships_sale_item_idx ON customer_memberships (sale_item_id)
  WHERE sale_item_id IS NOT NULL;

-- The free internet code of a member: at most one a day (the shop's day). The code itself is on
-- the sale line, like every code that is handed out.
CREATE TABLE membership_wifi_grants (
  id           bigserial PRIMARY KEY,
  customer_id  uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  day          date NOT NULL,
  product_id   uuid REFERENCES products(id) ON DELETE SET NULL,
  sale_id      uuid REFERENCES sales(id) ON DELETE SET NULL,
  sale_item_id bigint REFERENCES sale_items(id) ON DELETE SET NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_wifi_grants_once_a_day UNIQUE (customer_id, day)
);
