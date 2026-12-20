# FleetOS — Phase D Stage 2 Hardware Verification & Vehicle Lock Report

**Date:** 2026-12-20  
**Issues:** `D-06` (Physical Hardware — **`BLOCKED`**), `SCOPE-LOCK-01` (Remote Vehicle Lock — **`DEFERRED`**)

## 1. TCP Ingestion Audit Findings (`D-06`)
- **Production Wiring:** `TcpTelemetryService` ([tcp-telemetry.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/tcp-telemetry.service.ts)) is registered and exported in `GpsModule`, backed by `PrismaService.resolveTcpDeviceByImei()` and PostgreSQL `fn_gps_resolve_tcp_device_by_imei(TEXT)` (CI Run `#46` verified `fleetos_app` gets `42501` denied; `fleetos_auth` resolves strictly non-secret metadata for active `THIRD_PARTY_HARDWARE` devices and fails closed if >1 row matches).
- **Safe Default & Production Exposure Guard:** Disabled by default (`TCP_INGEST_ENABLED=false`). Added fail-closed production check refusing non-loopback `TCP_INGEST_HOST` (`0.0.0.0`, public IP) when `NODE_ENV=production` unless `TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true` acknowledges external TLS/mTLS proxy or private APN/VPN termination.
- **Durability & Acknowledgement Semantics:**
  - `BoundedPacketDeduplicator` splits `has()` / `mark()` (`inFlightFingerprints` prevents concurrent duplicate double-enqueue).
  - Duplicate fingerprint is marked **strictly after** `TelemetryQueueService.enqueueTelemetryBatch()` or `TelemetryProcessorService.processReadings()` resolves cleanly.
  - Transient DB/Redis failure replies `ACK=0` (device retains packet and retries; never silently dropped on retry!).
  - Corrupted CRC / malformed frames reply `ACK=0`; valid durably persisted frames reply `decoded.readings.length`.
- **Protocol Hardening:** `CRC-16/IBM` (`0xBB3D` vector), 15-digit Luhn IMEI handshake, byte-4 preamble check (`0x00000000`), `64 KB` max frame cap (`2x` buffer cap), `maxConnections`, idle timeout, per-socket rate limit, `(0,0)` & clock-skew rejection, graceful `onModuleDestroy()` socket drain.

## 2. Physical Device Identification Required (`BLOCKED`)
FleetOS does **not** assume your device is Teltonika-compatible. Required before physical testing:
1. Device label photograph (mask full IMEI if posting publicly).
2. Manufacturer, exact model/SKU, hardware revision, and firmware version.
3. Supported protocol (`Codec 8/8E`, `GT06` variant, Queclink, Meitrack, JSON/HTTP, UDP, MQTT).
4. Supported transport (`TCP`/`UDP`/`HTTP`/`MQTT`, TLS/mTLS support) and configurable server/APN settings.
5. Device authentication mechanism (IMEI handshake, token, HMAC, mTLS cert).
6. Official protocol manual + 5 anonymized raw hex/JSON captures (no-fix, moving, ignition off, sensor event, offline burst).

Once provided, execute the 10-step bench procedure in [HARDWARE_ONBOARDING_SPEC.md](./HARDWARE_ONBOARDING_SPEC.md#3-repeatable-hardware-bench-testing-procedure-execute-once-hardware-is-finalized).

## 3. Vehicle Lock / Immobilization Scope Control (`SCOPE-LOCK-01` — `DEFERRED`)
- Repository-wide search confirmed **zero** remote lock, unlock, door-control, immobilization, or engine-cutoff code exists (`ARCHITECTURE.md`, `SECURITY.md`, `SYSTEM_ARCHITECTURE.md`, `HARDWARE_ONBOARDING_SPEC.md`, `PHYSICAL_GPS_DEVICE_ONBOARDING.md`, and `TODO.md` all prohibit it in v1).
- No physical lock controller or outbound command interface is implemented.
- **Proposal if required later (separate owner-approved phase):** Confirm OEM-approved hardware relay/output support, dual-approval RBAC (`ORG_OWNER` + safety verifier), vehicle ownership check, **stationary `speed === 0` + ignition/geofence safety interlocks**, hardware manual override, immutable audit trail, encrypted signed command delivery, retry/timeout failure recovery, and physical command acknowledgement.
