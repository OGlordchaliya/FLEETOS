# FleetOS — GPS Provider & Protocol Compatibility Matrix

**Last Updated:** 2026-12-27 *(See also [PHASE_D_GPS_INTEGRATION_MATRIX.md](./PHASE_D_GPS_INTEGRATION_MATRIX.md) for the full Phase D closure table)*  
**Phase:** D — Stage 2

> [!NOTE]
> FleetOS strictly separates **implemented**, **unit/mock/loopback tested**, **CI-verified**, **live sandbox verified**, and **physical hardware verified** states. External blockers are never masked as verified.

## 1. Cloud / Webhook / Simulator Providers (`GpsAdapterRegistry`)

| Provider Code | Mode / Protocols | Adapter Implemented | Unit / Mock-HTTP Verified | Live PG / Redis CI Verified | Live Sandbox / Hardware Verified | Verification Status | Remaining Blocker |
|---|---|---|---|---|---|---|---|
| `SIMULATOR` | `SIMULATOR` (dev/test only) | Yes | Yes | Yes (`27/27` CI Run `#61`) | N/A (synthetic) | **`VERIFIED`** *(dev-only)* | Intentionally disabled in prod unless `ENABLE_GPS_SIMULATOR=true` |
| `GENERIC_WEBHOOK` | `WEBHOOK` (`x-fleetos-signature`) | Yes | Yes | Yes (`webhook-security` + E2E) | Generic contract | **`GENERIC_CONTRACT`** | Vendor payload mapping if customized |
| `THIRD_PARTY_WEBHOOK` | `WEBHOOK` (`x-webhook-signature`) | Yes | Yes | Yes (`integration-onboarding` + `D-08`) | Generic contract | **`GENERIC_CONTRACT`** | Real partner webhook test |
| `SAMSARA` (`D-04`) | `HTTP_POLL`, `WEBHOOK` (`X-Samsara-Signature`) | **Yes** (`samsara.adapter.ts`) | **Yes** (`samsara-adapter.spec.ts` `7/7`, `oem-sync-security.spec.ts` `7/7`) | Tenant/role TX verified (`Run #61`) | **No (`BLOCKED`)** | **`IMPLEMENTED_UNVERIFIED_LIVE`** | Official Samsara sandbox token, webhook secret & test org |
| `GEOTAB` (`D-05`) | `HTTP_POLL` (MyGeotab JSON-RPC `/apiv1`) | **Yes** (`geotab.adapter.ts`) | **Yes** (`geotab-adapter.spec.ts` `6/6`, `oem-sync-security.spec.ts` `7/7`) | Tenant/role TX verified (`Run #61`) | **No (`BLOCKED`)** | **`IMPLEMENTED_UNVERIFIED_LIVE`** | Official MyGeotab sandbox DB & API service user |

## 2. Device Wire Protocol Decoders (`ProtocolAdapterRegistry` via `createDefaultProtocolAdapterRegistry`)

| Adapter Code | Transport | Implemented | Unit / Loopback Verified | Physical Hardware Verified | Status | Remaining Blocker |
|---|---|---|---|---|---|---|
| `CANONICAL_JSON_HTTP` | `HTTP_WEBHOOK` | Yes | Yes (`protocol-ingestion.spec.ts`) | Generic contract | **`IMPLEMENTED`** | Customer gateway mapping |
| `TELTONIKA_CODEC8` (`0x08` & `0x8E`) | `TCP` (`TcpTelemetryGateway` + optional `node:tls` mTLS) | **Yes** (`teltonika-codec8.adapter.ts` + `tcp-telemetry-gateway.ts`) | **Yes** (`teltonika-tcp-gateway.spec.ts` `10/10`, real loopback TCP & mTLS) | **No (`BLOCKED`)** | **`IMPLEMENTED_UNVERIFIED_LIVE`** | Confirm physical device is Teltonika, exact model/firmware, IO map & bench capture + L4 TLS proxy (`D-06`) |
| `GT06` | `TCP` | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** | Clone protocol variants diverge; exact vendor/model manual & packet capture required |
| `UDP_TRACKER_BINARY` | `UDP` | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** | Vendor UDP framing, ACK semantics & auth spec required |
| `MQTT_GENERIC` | `MQTT` | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** | MQTT broker, mTLS CA, topic ACL tenant scheme & payload schema required |

## 3. Canonical Telemetry Field Support

| Field | `SIMULATOR` | `GENERIC_WEBHOOK` | `THIRD_PARTY_WEBHOOK` | `SAMSARA` | `GEOTAB` | `TELTONIKA_CODEC8` |
|---|---|---|---|---|---|---|
| `latitude` / `longitude` | Yes | Yes | Yes | Yes | Yes (`LogRecord`) | Yes (`int32 / 1e7`) |
| `speedKmh` | Yes | Yes | Yes | Yes (`mph * 1.609344`) | Yes (km/h native) | Yes (uint16 km/h) |
| `heading` | Optional | Optional | Optional | Yes (`headingDegrees`) | `null` (not in `LogRecord`) | Yes (`angle 0..360`) |
| `ignitionOn` | Optional | Optional | Optional | Yes (`engineStates`) | Yes (`DiagnosticIgnitionId`) | Yes (`IO 239`) |
| `odometerKm` | Optional | Optional | Optional | Yes (`obdOdometerMeters / 1000`) | Yes (`DiagnosticOdometerId / 1000`) | Yes (`IO 16 / 1000`) |
| `fuelLevelPct` | Optional | Optional | Optional | Yes (`fuelPercents`) | Yes (`DiagnosticFuelLevelId`) | `null` (model IO dependent) |
| `sensors` (voltage, GSM, sats, etc.) | Optional | Optional | Optional | `isEcuSpeed`, `engineState` | `null` | `codecId`, `priority`, `satellites`, `altitudeMeters`, `IO 66/67/21/69`, `NX` hex |
| `recordedAt` vs `receivedAt` | Separate | Separate | Separate | Separate | Separate | Separate (8B ms UTC epoch) |
| `isSimulated` | **`true`** | `false` | `false` | `false` | `false` | `false` |
| `dataSource` | `SIMULATOR` | `WEBHOOK` | `THIRD_PARTY_HARDWARE` | `OEM_API` | `OEM_API` | `THIRD_PARTY_HARDWARE` |
| `ingestProtocol` | `SIMULATOR` | `WEBHOOK` | `WEBHOOK` | `HTTP_POLL` / `WEBHOOK` | `HTTP_POLL` | `TCP_GATEWAY` |
