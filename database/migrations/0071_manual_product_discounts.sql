-- An owner may keep a discount until it is manually stopped.
ALTER TABLE product_discounts ALTER COLUMN ends_at DROP NOT NULL;
