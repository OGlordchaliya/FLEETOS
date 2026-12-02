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

1. **Simulator (`SIMULATOR`)** — Development and demo only; strictly tagged `isSimulated: true` and surfaced with a visible simulation badge.
2. **Generic Authorized Webhook (`GENERIC_WEBHOOK`)** — For third-party devices or telematics gateways pushing signed JSON payloads.
3. **OEM / Third-Party API Connectors** — Added incrementally only after verifying official vendor API docs, OAuth/API credentials, and customer authorization.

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
