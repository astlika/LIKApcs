-- Transactional local queue for future commercial usage events. No customer data or credentials.
-- The queue is not a central billing ledger and is not connected to business operations yet.
CREATE TABLE commercial_usage_outbox (
  event_id uuid PRIMARY KEY,
  event_type text NOT NULL CHECK (event_type IN ('PRODUCT_UNIT', 'GAMING_SESSION')),
  source_kind text NOT NULL CHECK (source_kind IN ('sale_item', 'gaming_session')),
  source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 128),
  quantity bigint NOT NULL CHECK (quantity > 0 AND quantity <= 9007199254740991),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commercial_usage_outbox_source_unique UNIQUE (source_kind, source_id),
  CONSTRAINT commercial_usage_outbox_source_type CHECK (
    (source_kind = 'sale_item' AND event_type = 'PRODUCT_UNIT') OR
    (source_kind = 'gaming_session' AND event_type = 'GAMING_SESSION' AND quantity = 1)
  )
);
CREATE INDEX commercial_usage_outbox_pending_idx
  ON commercial_usage_outbox (occurred_at, event_id) WHERE delivered_at IS NULL;
