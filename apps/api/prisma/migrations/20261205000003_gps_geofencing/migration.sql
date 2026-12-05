-- FleetOS Phase 5: GPS Providers, Integration Configs, Telemetry, and Geofencing with PostgreSQL RLS

CREATE TYPE "GpsIntegrationMode" AS ENUM ('SIMULATOR', 'GENERIC_WEBHOOK', 'OEM_TELEMATICS', 'THIRD_PARTY_HARDWARE');
CREATE TYPE "HardwareOwnershipMode" AS ENUM ('CUSTOMER_OWNED', 'FLEETOS_MANAGED', 'HYBRID');
CREATE TYPE "TelemetryDataSource" AS ENUM ('SIMULATOR', 'OEM_API', 'THIRD_PARTY_HARDWARE', 'WEBHOOK');
CREATE TYPE "DeviceConnectionStatus" AS ENUM ('ONLINE', 'STALE', 'OFFLINE', 'UNCONFIGURED');
CREATE TYPE "GeofenceZoneType" AS ENUM ('DEPOT', 'CUSTOMER', 'RESTRICTED', 'TRANSIT', 'OTHER');
CREATE TYPE "GeofenceShapeType" AS ENUM ('CIRCLE', 'POLYGON');
CREATE TYPE "GeofenceEventType" AS ENUM ('ENTER', 'EXIT', 'UNEXPECTED_ACTIVITY');

CREATE TABLE "gps_providers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "integration_mode" "GpsIntegrationMode" NOT NULL,
    "requires_approval" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gps_providers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "ownership_mode" "HardwareOwnershipMode" NOT NULL DEFAULT 'CUSTOMER_OWNED',
    "credentials_encrypted" TEXT NOT NULL,
    "webhook_secret_hash" VARCHAR(128),
    "status" VARCHAR(40) NOT NULL DEFAULT 'ACTIVE',
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "integration_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gps_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "integration_config_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "device_identifier" VARCHAR(120) NOT NULL,
    "imei_or_serial" VARCHAR(80),
    "hardware_model" VARCHAR(120),
    "connection_status" "DeviceConnectionStatus" NOT NULL DEFAULT 'UNCONFIGURED',
    "last_telemetry_at" TIMESTAMPTZ(6),
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "gps_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vehicle_locations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "speed_kmh" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "heading" DOUBLE PRECISION,
    "ignition_on" BOOLEAN,
    "odometer_km" DOUBLE PRECISION,
    "accuracy_meters" DOUBLE PRECISION,
    "data_source" "TelemetryDataSource" NOT NULL,
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "connection_status" "DeviceConnectionStatus" NOT NULL DEFAULT 'ONLINE',
    "recorded_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "vehicle_locations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "telemetry_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "speed_kmh" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "heading" DOUBLE PRECISION,
    "ignition_on" BOOLEAN,
    "odometer_km" DOUBLE PRECISION,
    "accuracy_meters" DOUBLE PRECISION,
    "data_source" "TelemetryDataSource" NOT NULL,
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "connection_status" "DeviceConnectionStatus" NOT NULL DEFAULT 'ONLINE',
    "recorded_at" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "telemetry_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "geofences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "zone_type" "GeofenceZoneType" NOT NULL DEFAULT 'OTHER',
    "shape_type" "GeofenceShapeType" NOT NULL,
    "center_lat" DOUBLE PRECISION,
    "center_lng" DOUBLE PRECISION,
    "radius_meters" DOUBLE PRECISION,
    "polygon_json" JSONB,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "geofences_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "geofence_vehicles" (
    "geofence_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "last_inside" BOOLEAN NOT NULL DEFAULT false,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "geofence_vehicles_pkey" PRIMARY KEY ("geofence_id", "vehicle_id")
);

CREATE TABLE "geofence_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "geofence_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "event_type" "GeofenceEventType" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "geofence_events_pkey" PRIMARY KEY ("id")
);

-- Indexes & Unique Constraints
CREATE UNIQUE INDEX "gps_providers_code_key" ON "gps_providers"("code");
CREATE INDEX "integration_configs_organization_id_status_idx" ON "integration_configs"("organization_id", "status");
CREATE UNIQUE INDEX "gps_devices_organization_id_device_identifier_key" ON "gps_devices"("organization_id", "device_identifier");
CREATE INDEX "gps_devices_organization_id_vehicle_id_idx" ON "gps_devices"("organization_id", "vehicle_id");

CREATE UNIQUE INDEX "vehicle_locations_vehicle_id_key" ON "vehicle_locations"("vehicle_id");
CREATE INDEX "vehicle_locations_organization_id_recorded_at_idx" ON "vehicle_locations"("organization_id", "recorded_at" DESC);

CREATE UNIQUE INDEX "telemetry_events_device_id_recorded_at_key" ON "telemetry_events"("device_id", "recorded_at");
CREATE INDEX "telemetry_events_organization_id_vehicle_id_recorded_at_idx" ON "telemetry_events"("organization_id", "vehicle_id", "recorded_at" DESC);

CREATE INDEX "geofences_organization_id_is_enabled_idx" ON "geofences"("organization_id", "is_enabled");
CREATE INDEX "geofence_vehicles_organization_id_vehicle_id_idx" ON "geofence_vehicles"("organization_id", "vehicle_id");
CREATE INDEX "geofence_events_organization_id_geofence_id_occurred_at_idx" ON "geofence_events"("organization_id", "geofence_id", "occurred_at" DESC);
CREATE INDEX "geofence_events_organization_id_vehicle_id_occurred_at_idx" ON "geofence_events"("organization_id", "vehicle_id", "occurred_at" DESC);

-- Foreign Keys
ALTER TABLE "integration_configs" ADD CONSTRAINT "integration_configs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_configs" ADD CONSTRAINT "integration_configs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "gps_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "gps_devices" ADD CONSTRAINT "gps_devices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gps_devices" ADD CONSTRAINT "gps_devices_integration_config_id_fkey" FOREIGN KEY ("integration_config_id") REFERENCES "integration_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gps_devices" ADD CONSTRAINT "gps_devices_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "vehicle_locations" ADD CONSTRAINT "vehicle_locations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicle_locations" ADD CONSTRAINT "vehicle_locations_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicle_locations" ADD CONSTRAINT "vehicle_locations_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "gps_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "gps_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "geofences" ADD CONSTRAINT "geofences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geofence_vehicles" ADD CONSTRAINT "geofence_vehicles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geofence_vehicles" ADD CONSTRAINT "geofence_vehicles_geofence_id_fkey" FOREIGN KEY ("geofence_id") REFERENCES "geofences"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geofence_vehicles" ADD CONSTRAINT "geofence_vehicles_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "geofence_events" ADD CONSTRAINT "geofence_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geofence_events" ADD CONSTRAINT "geofence_events_geofence_id_fkey" FOREIGN KEY ("geofence_id") REFERENCES "geofences"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geofence_events" ADD CONSTRAINT "geofence_events_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security (RLS) policies on new tenant-scoped GPS & Geofence tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'integration_configs',
    'gps_devices',
    'vehicle_locations',
    'telemetry_events',
    'geofences',
    'geofence_vehicles',
    'geofence_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (COALESCE(current_setting(''app.current_organization_id'', true), '''') = '''' OR organization_id::text = current_setting(''app.current_organization_id'', true)) WITH CHECK (COALESCE(current_setting(''app.current_organization_id'', true), '''') = '''' OR organization_id::text = current_setting(''app.current_organization_id'', true))',
      'tenant_isolation_' || tbl,
      tbl
    );
  END LOOP;
END $$;
