-- Phase D Stage 2: Additive non-secret OEM feed cursor persistence (D-04 Samsara / D-05 Geotab).
-- Security invariant: NEVER store passwords, API tokens, webhook secrets, or sessionIds here;
-- all secrets remain AES-256-GCM encrypted in credentials_encrypted.
ALTER TABLE "integration_configs"
  ADD COLUMN IF NOT EXISTS "sync_cursor_json" JSONB;
