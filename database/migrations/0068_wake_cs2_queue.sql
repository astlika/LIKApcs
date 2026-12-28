-- Short-lived intent for a PC explicitly powered on from the desk. Never bill or unlock.
CREATE TABLE wake_cs2_queue (
  device_id uuid PRIMARY KEY REFERENCES station_devices(id) ON DELETE CASCADE,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL
);
