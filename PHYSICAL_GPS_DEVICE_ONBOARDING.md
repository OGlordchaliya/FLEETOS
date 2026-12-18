# FleetOS — Physical GPS Device Onboarding & Identification Request (`D-06`)

**Last Updated:** 2026-12-18  
**Issue ID:** `D-06`  
**Status:** **Teltonika Codec 8 / 8E Decoder & Loopback TCP Gateway Implemented & Tested — Live Physical Hardware Verification `BLOCKED`**

> [!IMPORTANT]
> FleetOS does **not** claim physical compatibility with your specific GPS tracker until its manufacturer, exact model, firmware, protocol variant, and live packet captures are confirmed and bench-tested. A simulator or loopback packet test is **not** a substitute for physical hardware verification.

## 1. Action Required From Project Owner (Hardware Identification Checklist)

Please share the following so we can confirm whether the existing `TELTONIKA_CODEC8` decoder matches your hardware directly or whether a dedicated adapter (e.g., GT06 variant, Concox, Coban, Queclink, Meitrack, or UDP/MQTT) is needed:

1. **Clear photograph of the device label** (front/back stickers showing brand, model, FCC/CE/IMEI prefix — mask full IMEI if desired when posting publicly).
2. **Manufacturer & exact model** (e.g., Teltonika FMB920 / FMC130, Concox GT06N, Queclink GV300, etc.).
3. **Firmware version** (from vendor configurator or SMS status command).
4. **IMEI format** (15-digit Luhn-checked numeric vs alphanumeric serial).
5. **Supported transports** (`TCP`, `UDP`, `HTTP/HTTPS`, `MQTT`, TLS/mTLS support).
6. **Configurable server settings** (IP/domain, port, TLS toggle, APN, reporting interval, buffer mode).
7. **Authentication mechanism** (IMEI handshake, device token, HMAC secret, mTLS client cert, IP allowlist).
8. **Official protocol manual / packet documentation** (especially IO element IDs, endianness, CRC/checksum rules, ACK format, ignition/odometer/fuel scaling).
9. **At least 5 anonymized raw hex/JSON sample captures:**
   - Cold start / no GPS fix
   - Normal moving fix
   - Ignition off / parked
   - Sensor / alarm event (if supported)
   - Buffered offline reconnect burst

## 2. What Is Already Implemented for `D-06`

- **Teltonika Codec 8 (`0x08`) & Codec 8 Extended (`0x8E`) Decoder** — [teltonika-codec8.adapter.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/teltonika-codec8.adapter.ts):
  - Standard `CRC-16/IBM` verification (`init = 0x0000`, reflected polynomial `0xA001`), preamble `0x00000000`, Data Field Length, `N1 === N2`, and bounds-checked parsing for `1/2/4/8`-byte IO elements + Codec 8E variable-length `NX` IO elements.
  - IMEI handshake parser (`[2B length][ASCII IMEI]`) with 15-digit Luhn checksum validation and 4-byte big-endian record ACK encoder.
  - Maps documented AVL IO IDs (`239` Ignition, `16` Total Odometer m→km, `66` External Voltage mV, `67` Battery Voltage mV, `21` GSM Signal, `69` GNSS Status) without fabricating missing fields.
- **Hardened TCP Frame Receiver** — [tcp-telemetry-gateway.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/tcp-telemetry-gateway.ts):
  - **Disabled by default** (does not bind any public port unless explicitly started).
  - Enforces `maxConnections`, per-socket `idleTimeoutMs`, `64 KB` max frame cap, per-socket packet rate limit, IMEI Luhn handshake + tenant-scoped device authorization (`authorizeProtocolDevice`), `BoundedPacketDeduplicator`, `0x01`/`0x00` handshake ACKs, and 4-byte record count ACKs.
- **Explicitly Blocked Until Spec Confirmed:** `GT06` (manufacturer clone variants diverge), `UDP_TRACKER_BINARY`, and `MQTT_GENERIC`.

## 3. Physical Hardware Onboarding Workflow (Once Device Is Confirmed)

1. Register a staging integration (`POST /api/v1/gps/integrations`) for the verified protocol/tenant.
2. Register the GPS device IMEI (`POST /api/v1/gps/devices` — enforces subscription quota and tenant uniqueness).
3. Pair the device to a staging vehicle (`POST /api/v1/gps/devices/:id/pair` — verifies tenant vehicle ownership).
4. Point the tracker to the staging ingress endpoint/port (with TLS/firewall restrictions).
5. Run all 10 bench verification steps in [HARDWARE_ONBOARDING_SPEC.md](./HARDWARE_ONBOARDING_SPEC.md#3-repeatable-hardware-bench-testing-procedure-execute-once-hardware-is-finalized), recording actual connection success, packet decoding, IMEI/coord/timestamp validation, DB + PostGIS insertion, WebSocket delivery, reconnect bursts, and offline sweeper transitions.
6. Confirm remote immobilization / engine cutoff commands remain **disabled** (out of scope for FleetOS v1).
