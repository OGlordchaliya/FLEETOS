# FleetOS — Physical GPS Hardware Onboarding Specification & Test Procedure

**Last Updated:** 2026-12-15  
**Related Issues:** `D-04` (Samsara — `BLOCKED`), `D-05` (Geotab — `BLOCKED`), `D-06` (Physical Hardware / TCP / UDP / MQTT — `BLOCKED`)

> [!IMPORTANT]
> FleetOS does **not** claim universal GPS hardware compatibility. Only `SIMULATOR` (dev/test only), `GENERIC_WEBHOOK` (`x-fleetos-signature`), and `THIRD_PARTY_WEBHOOK` (`x-webhook-signature`) are implemented in runtime. Native `TCP`, `UDP`, `MQTT`, `SAMSARA`, and `GEOTAB` adapters remain explicitly `BLOCKED` until official vendor specifications, sample captures, and credentials/hardware are verified.

## 1. Required Information From Hardware Manufacturer / Vendor

Before implementing a device-specific `GpsProtocolDecoderAdapter`, collect and attach:

1. **Identity & Firmware:** Manufacturer name, exact hardware model, SKU, hardware revision, and firmware version.
2. **Transport Protocol:** Exact transport (`TCP`, `UDP`, `HTTP/HTTPS`, `MQTT`, or OEM REST/webhook) and TLS/mTLS support.
3. **Authentication & Security:** Device auth scheme (IMEI whitelist + mTLS cert, HMAC secret, bearer token, or IP allowlist).
4. **Packet / Payload Format:** Official protocol spec (e.g., Codec 8/8E, JSON schema, Protobuf `.proto`), endianness, checksum/CRC rules, ACK requirements, and maximum packet size.
5. **Telemetry Field Mapping:** Latitude/longitude scale & hemisphere, timestamp timezone (must normalize to UTC ISO-8601), speed units (`km/h`, `mph`, `knots`), heading (`0–360°`), ignition bit, odometer units, fuel sensor scaling, and vendor IO element IDs.
6. **Sample Captures:** At least 5 anonymized raw hex/JSON packet captures: cold start / no-fix, normal motion, ignition off / parked, sensor alert, and buffered offline reconnect burst.
7. **Safety Prohibition:** Confirm remote immobilization, engine cutoff, and door-lock commands are **disabled/out-of-scope** for FleetOS v1.

## 2. External Cloud OEM Requirements (`D-04` & `D-05`)

- **`D-04` Samsara (`BLOCKED`):** Official API v2 docs for vehicle stats/locations feed, cursor pagination contract, webhook HMAC signature header & timestamp replay rules, OAuth/API token scope, rate-limit headers, and sandbox org credentials.
- **`D-05` Geotab (`BLOCKED`):** Official MyGeotab API version & JSON-RPC `Authenticate` / `GetFeed` (`Device`, `LogRecord`, `StatusData`) contract, `fromVersion` cursor durability rules, credential rotation policy, and sandbox database credentials.

## 3. Repeatable Hardware Bench Testing Procedure (Execute Once Hardware Is Finalized)

1. Register a dedicated test organization (`Org A`) and a second isolation organization (`Org B`) in staging.
2. Configure the provider adapter integration in `/integrations` and pair the test device IMEI/serial to a staging vehicle.
3. **Valid Packet Test:** Transmit a real GNSS-fixed packet; assert DB persistence in `telemetry_events` + `vehicle_locations`, PostGIS `geom` sync (`SRID 4326`), `isSimulated = false`, and WebSocket broadcast only to `org:<Org A>`.
4. **Invalid / Malformed Packet Test:** Send truncated hex/JSON, bad CRC, out-of-range lat/lng (`95.0, 200.0`), and negative speed; assert safe rejection with zero DB corruption.
5. **Duplicate Packet Test:** Re-send the identical packet twice; assert deduplication (`BoundedPacketDeduplicator` + `ON CONFLICT (device_id, recorded_at) DO NOTHING`) yields 1 persisted row.
6. **Unknown / Unauthorized Device Test:** Send packet from unregistered IMEI or disabled device; assert `401`/`403` rejection and audit event.
7. **Timestamp Skew Test:** Send timestamps `>24h` stale or `>5m` in future; assert rejection.
8. **Disconnect / Reconnect Burst:** Power-cycle tracker for 15 minutes; confirm `MaintenanceSweeperWorker` transitions `ONLINE -> STALE -> OFFLINE` and raises deduplicated `DEVICE_OFFLINE` alert, then verify buffered reconnect packets ingest chronologically without overwriting newer `vehicle_locations`.
9. **Cross-Tenant Test:** Attempt to deliver `Org A`'s device ID against `Org B`'s integration config/token; assert `403` rejection and zero leakage on `Org B`'s `/live-tracking`.
10. **Sustained Load & DLQ Test:** Replay 1,000 buffered packets and confirm zero dropped data, bounded memory, and clean DLQ recovery if DB is temporarily unavailable.
