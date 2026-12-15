# FleetOS — GPS Integration Architecture

## 1. Core Principle: Map Display vs. GPS Telemetry

A map provider (Google Maps, Mapbox, MapLibre/OSM) renders tiles, routes, and markers. It does **not** supply real-time vehicle GPS coordinates. Actual coordinates must originate from an authorized GPS hardware device, OEM telematics API, or approved webhook feed—or, strictly in development/testing, the FleetOS Simulator.

## 2. Standard Adapter Interface

All telemetry integrations implement `GpsProviderAdapter` in `apps/api`:

- `validateCredentials(config)`
- `normalizePayload(rawPayload, context) -> NormalizedTelemetry[]`
- `healthCheck(config)`

Every normalized record contains:
`vehicleId`, `deviceId`, `latitude`, `longitude`, `speedKmh`, `heading`, `ignitionOn`, `odometerKm`, `accuracyMeters`, `recordedAt`, `dataSource`, `isSimulated`, `connectionStatus`.

## 3. Supported Integration Modes

1. **Simulator (`SIMULATOR`)** — Development and demo only; strictly tagged `isSimulated: true`, surfaces an explicit Development Simulator warning in `/integrations` with zero secret input fields (submitting `{ mode: 'dev_simulator' }`), and is rejected in production unless `ENABLE_GPS_SIMULATOR=true`.
2. **Generic Authorized Webhook (`GENERIC_WEBHOOK`)** — Signed JSON webhooks using `x-fleetos-timestamp`, `x-fleetos-signature` (`sha256=<HMAC-SHA256>`), and optional `x-fleetos-nonce` (`D-08` UI uses password-masked secret input, status verification via `POST /gps/integrations/:id/verify`, and secret rotation via `PATCH /gps/integrations/:id/credentials`).
3. **Provider-Signed Third-Party Webhook (`THIRD_PARTY_WEBHOOK`)** — Seeded in `gps_providers` (`GpsIntegrationMode.THIRD_PARTY_HARDWARE`) with `x-webhook-timestamp`, `x-webhook-signature` (`v1=<hex>` or `sha256=<hex>`), optional `x-webhook-id`, and its own independent webhook secret onboarding workflow (`D-08`).
4. **OEM / Physical Hardware Protocol Connectors (`D-04` Samsara, `D-05` Geotab, `D-06` Teltonika / TCP/UDP/MQTT)** — Currently **NOT IMPLEMENTED / `BLOCKED`** (`HTTP_POLL`, `TCP_GATEWAY`, `UDP_GATEWAY`, `MQTT_GATEWAY` exist in the `IngestProtocol` type contract only and are explicitly marked **Unsupported** in `/integrations`); added incrementally only after verifying official vendor API/hardware docs and explicit Stage 2 authorization.

## 4. 10-Step Customer Onboarding Flow

1. Create organization
2. Add vehicles
3. Select GPS integration type (Customer-owned / FleetOS-managed / Hybrid)
4. Select authorized GPS provider
5. Register device identifiers
6. Configure encrypted integration credentials
7. Pair each device to a vehicle
8. Validate incoming telemetry payload
9. Display live device connection status (`ONLINE`, `STALE`, `OFFLINE`)
10. Surface vehicle on live tracking map once valid coordinates arrive
