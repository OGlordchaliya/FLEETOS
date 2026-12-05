-- FleetOS Phase B: GPS Webhook Replay Protection Table (Strict Fail-Closed Tenant RLS)

CREATE TABLE "webhook_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "integration_config_id" UUID NOT NULL,
    "replay_key" VARCHAR(128) NOT NULL,
    "request_timestamp" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "webhook_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "webhook_receipts_integration_config_id_replay_key_key"
  ON "webhook_receipts"("integration_config_id", "replay_key");

CREATE INDEX "webhook_receipts_organization_id_expires_at_idx"
  ON "webhook_receipts"("organization_id", "expires_at");

ALTER TABLE "webhook_receipts"
  ADD CONSTRAINT "webhook_receipts_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "webhook_receipts"
  ADD CONSTRAINT "webhook_receipts_integration_config_id_fkey"
  FOREIGN KEY ("integration_config_id") REFERENCES "integration_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "webhook_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_receipts" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_isolation_webhook_receipts" ON "webhook_receipts"
  USING ("organization_id" = public.fn_current_tenant_id())
  WITH CHECK ("organization_id" = public.fn_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON "webhook_receipts" TO "fleetos_app";
