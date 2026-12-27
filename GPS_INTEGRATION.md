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
4. **Commercial OEM Adapters (`D-04` Samsara API v2 & `D-05` MyGeotab JSON-RPC) and Physical Hardware Protocol Connectors (`D-06` Teltonika Codec 8/8E + `TcpTelemetryGateway`)** — Code adapters, SSRF DNS pinning, native TLS `1.2+`/mTLS support, and unit/mock-HTTP/loopback tests are implemented (`HTTP_POLL` + `TCP_GATEWAY` explicitly badged `Pending Live Sandbox` / `Pending Hardware` in `/integrations`), while **live external qualification remains `BLOCKED`** pending vendor credentials and physical tracker captures. `GT06`, `UDP_TRACKER_BINARY`, and `MQTT_GENERIC` remain **unimplemented / `Unsupported`** (`BlockedProtocolAdapter`). Remote lock/immobilization (`SCOPE-LOCK-01`) stays **`DEFERRED` (`0` code)**. See [PHASE_D_GPS_INTEGRATION_MATRIX.md](./PHASE_D_GPS_INTEGRATION_MATRIX.md) and [PHASE_D_EXTERNAL_QUALIFICATION_CHECKLIST.md](./PHASE_D_EXTERNAL_QUALIFICATION_CHECKLIST.md).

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
