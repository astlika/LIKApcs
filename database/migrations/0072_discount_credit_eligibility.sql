-- Existing discounts retain their previous behaviour. Eligibility applies only to new sales;
-- existing accepted orders and completed/offline sales keep their agreed snapshots.
ALTER TABLE product_discounts ADD COLUMN allow_on_credit boolean NOT NULL DEFAULT true;
