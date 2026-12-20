# FleetOS — Phase D Stage 2 GPS Hardware & Protocol Compatibility

**Date:** 2026-12-20  
**Primary Issue:** `D-06` (related `D-04`, `D-05`, `D-08`)

> [!IMPORTANT]
> FleetOS **never** assumes that the Project Owner's physical GPS device is Teltonika-compatible. Physical hardware compatibility remains **`BLOCKED`** until manufacturer, exact model, firmware, protocol documentation, and real packet captures are supplied and bench-tested.

## 1. Protocol Support Truth Table

| Protocol / Adapter | Transport | Production Module Wired? | Implemented? | Automated Test Evidence | Physical Hardware Verified? | Status |
|---|---|---|---|---|---|---|
| `SIMULATOR` | HTTP API (dev-only) | Yes (`GpsModule`) | Yes | Unit + CI live PG/Redis | N/A (synthetic) | **`VERIFIED` *(dev-only)*** |
| `GENERIC_WEBHOOK` | HTTP Webhook | Yes (`GpsModule`) | Yes | `webhook-security`, `integration-onboarding`, CI E2E | Generic contract | **`GENERIC_CONTRACT`** |
| `THIRD_PARTY_WEBHOOK` | HTTP Webhook | Yes (`GpsModule`) | Yes | `integration-onboarding`, `IntegrationsPage` | Generic contract | **`GENERIC_CONTRACT`** |
| `SAMSARA` (`D-04`) | HTTPS Poll + Webhook | Yes (`GpsModule`) | Yes (`samsara.adapter.ts`) | Unit / mock-HTTP only | **No** | **`BLOCKED` *(live sandbox pending)*** |
| `GEOTAB` (`D-05`) | HTTPS JSON-RPC Poll | Yes (`GpsModule`) | Yes (`geotab.adapter.ts`) | Unit / mock-HTTP only | **No** | **`BLOCKED` *(live DB pending)*** |
| `TELTONIKA_CODEC8` (`0x08` / `0x8E`) | TCP (`TcpTelemetryService`) | **Yes (`GpsModule`, off by default via `TCP_INGEST_ENABLED=false`)** | Yes (`teltonika-codec8.adapter.ts`) | CRC vector, Codec 8/8E, durability retry, loopback TCP, concurrent sockets | **No** | **`BLOCKED` *(physical hardware pending)*** |
| `GT06` | TCP | No | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** (variant divergence) |
| `UDP_TRACKER_BINARY` | UDP | No | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** |
| `MQTT_GENERIC` | MQTT | No | **No** (`BlockedProtocolAdapter`) | Rejection test only | **No** | **`BLOCKED`** |

## 2. Information Required to Unblock Your Physical GPS Device (`D-06`)
1. Device label photograph (showing brand/model; mask full IMEI if posting publicly).
2. Manufacturer, exact model/SKU, hardware revision, and firmware version.
3. Supported protocol (Teltonika Codec 8/8E, GT06 variant, Queclink, Meitrack, JSON/HTTP, UDP, MQTT).
4. Communication transport (`TCP`/`UDP`/`HTTP`/`MQTT`, TLS/mTLS support) and configurable server/APN settings.
5. Device authentication mechanism (IMEI handshake, token, HMAC secret, mTLS client cert).
6. Official protocol manual (byte layout, IO IDs, scaling, CRC, ACK semantics).
7. Five anonymized raw captures: no-fix, moving, ignition off, sensor/event, and offline reconnect burst.

## 3. Remote Vehicle Lock / Immobilization Scope Control
- Confirmed **zero** remote lock, unlock, door control, immobilization, or engine-cutoff commands exist in FleetOS v1 (`ARCHITECTURE.md`, `SECURITY.md`, `SYSTEM_ARCHITECTURE.md`, `HARDWARE_ONBOARDING_SPEC.md`, `PHYSICAL_GPS_DEVICE_ONBOARDING.md`, `TODO.md` all prohibit them in v1).
- If required in a future release, a separate owner-approved phase must specify: hardware OEM authorization, dual-approval RBAC, vehicle-stationary speed=0 safety interlock, physical override compliance, immutable audit trail, and end-to-end signed command acknowledgement.
