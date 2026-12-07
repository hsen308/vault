CREATE TABLE IF NOT EXISTS vault_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_reminders (
  device_id TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot IN (1, 2)),
  reminder_minute INTEGER NOT NULL CHECK (reminder_minute BETWEEN 0 AND 1439),
  time_zone TEXT NOT NULL,
  subscription TEXT NOT NULL,
  last_sent_on TEXT,
  claim_token TEXT,
  claim_until INTEGER,
  PRIMARY KEY (device_id, slot)
);
CREATE INDEX IF NOT EXISTS vault_reminder_schedule ON vault_reminders (time_zone, reminder_minute);
