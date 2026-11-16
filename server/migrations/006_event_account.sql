-- account on events (contract common.schema.json#/$defs/account, architecture doc "Company accounts"):
-- which kind of account the AI tool was used with. NULL = the sensor didn't report it.
ALTER TABLE events ADD COLUMN account TEXT
    CHECK (account IN ('corporate', 'personal', 'anonymous', 'unknown'));
