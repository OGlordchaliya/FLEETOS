# FleetOS — Phase D Hardware & OEM Specification Requirements (`D-04`, `D-05`, `D-06`)

**Date:** 2026-12-09  
**Audit Scope Commit:** `36a21ba7aeb8088c2586805d4bc00c5df70ee018`  
**Authorization Status:** Planning & Requirements Documentation ONLY (**NO Stage 2 implementation authorized**)

> [!CAUTION]
> **No Fabricated Protocol or Vendor Assumptions:** As confirmed by the Project Owner, commercial OEM API credentials/sandbox accounts are unavailable and physical GPS hardware model, manufacturer, and protocol documentation have not been finalized. Accordingly, this document records only verified FleetOS codebase contracts and explicitly flags all vendor-specific URLs, signature headers, packet structures, and SDK requirements as **`REQUIRES_OFFICIAL_DOCUMENTATION`**.

---

## 1. Current Repository Compatibility Baseline

Inspection of [apps/api/src/gps/adapters/gps-provider-adapter.interface.ts](./apps/api/src/gps/adapters/gps-provider-adapter.interface.ts), [apps/api/prisma/seed.ts](./apps/api/prisma/seed.ts), and [apps/api/src/gps/gps.service.ts](./apps/api/src/gps/gps.service.ts) confirms the following verified state:

| Provider / Adapter | Registered in `GpsAdapterRegistry` | Seeded in `gps_providers` | Verification Status | Ingestion Support Today |
|---|---|---|---|---|
| `SIMULATOR` (`SimulatorGpsAdapter`) | Yes | Yes (`SIMULATOR`) | `VERIFIED` | Development / staging tick endpoint (`POST /gps/simulator/tick`); tagged `isSimulated = true`. |
| `GENERIC_WEBHOOK` (`GenericWebhookGpsAdapter`) | Yes | Yes (`GENERIC_WEBHOOK`) | `GENERIC_CONTRACT` | Signed HTTPS JSON webhooks (`x-fleetos-signature`, `x-fleetos-timestamp`, optional `x-fleetos-nonce`). |
| `THIRD_PARTY_WEBHOOK` (`ThirdPartyWebhookGpsAdapter`) | Yes | Yes (`THIRD_PARTY_WEBHOOK`) | `GENERIC_CONTRACT` | Signed HTTPS JSON webhooks (`x-webhook-signature`, `x-webhook-timestamp`, optional `x-webhook-id`). |
| **Samsara (`D-04`)** | **No** | **No** | **`BLOCKED`** | Rejected (`BadRequestException: Unsupported GPS provider adapter`) until Stage 2 + specs + sandbox. |
| **Geotab (`D-05`)** | **No** | **No** | **`BLOCKED`** | Rejected (`BadRequestException: Unsupported GPS provider adapter`) until Stage 2 + specs + sandbox. |
| **Teltonika / Physical Hardware (`D-06`)** | **No** | **No** | **`BLOCKED`** | Rejected (`PENDING_HARDWARE_SPEC`) until finalized device manual, protocol selection, and test vectors exist. |

---

## 2. Physical GPS Hardware Requirements (Unfinalized Device & `D-06` Teltonika Target)

Because a physical GPS device exists on the Project Owner's side without finalized manufacturer, model, or protocol specifications:

### Mandatory Hardware Inputs Needed Before Stage 2 Coding
1. **Manufacturer & Hardware Model Identification:** Exact vendor, hardware model, and firmware version (for example, Teltonika FMB-series vs non-Teltonika GNSS tracker; **not assumed** until confirmed).
2. **Official Protocol & Framing Documentation:**
   - Transport protocol actually enabled in device firmware: **TCP** stream, **UDP** datagrams, **MQTT** telemetry, or **HTTPS/HTTP webhook forwarding** via vendor gateway/FOTA platform.
   - Official vendor binary codec / payload framing document (if Teltonika: official Codec 8 / Codec 8 Extended / Codec 16 specification matching the confirmed firmware revision, ACK frame byte contract, and AVR/IO Element ID map for the specific vehicle wiring).
   - Sample real captured payload fixtures (hex binary frames with expected decoded coordinates/IO elements, or raw JSON gateway captures) verified from the actual hardware unit or vendor emulator.
3. **Device Identity, NAT & Clock Contract:**
   - How devices identify themselves at connection/packet level (15-digit IMEI, serial number, ICCID, or vendor-assigned unit ID mapped to `GpsDevice.imeiOrSerial` / `GpsDevice.deviceIdentifier`).
   - Behavior under mobile CGNAT / dynamic carrier IPs, reconnect backoff, buffer replay order (FIFO vs LIFO stored offline records), and UTC timestamp sync behavior (`recordedAt`).
4. **Device Transport Security Verification:**
   - Whether device firmware supports **TLS / mutual TLS (`mTLS`)**, pre-shared device tokens, static carrier APN private-VLAN / IPSec tunneling, or plaintext TCP only.
   - **Important Security Constraint:** Raw plaintext TCP without per-device cryptographic authentication cannot verify identity strictly from an unauthenticated IMEI string alone — IP allowlisting / private APN / VPN termination / gateway HMAC forwarding requirements must be explicitly signed off before exposing any TCP/UDP ingress port.

---

## 3. OEM Telematics Platform Requirements (`D-04` Samsara & `D-05` Geotab)

| Integration ID | Missing Official Artifacts Required Prior to Implementation | Codebase Prerequisites in FleetOS Stage 2 |
|---|---|---|
| **`D-04` (Samsara)** | 1. Official Samsara Developer API specification for vehicle stats / location feeds & pagination cursors.<br>2. Official webhook delivery signature specification (signing header name, timestamp format, base64/hex HMAC computation over raw body, replay tolerance).<br>3. Official OAuth 2.0 vs customer API token authentication model & required minimum read-only scopes.<br>4. Rate-limit (`Retry-After` / header) quotas, error JSON schema, and official test fixtures.<br>5. Non-production Samsara developer sandbox account or captured authorized tenant fixtures. | - Extend `IntegrationConfig` schema / credentials contract for API token vs OAuth refresh secrets encrypted under AES-256-GCM (`orgId:SAMSARA`) + polling cursor column.<br>- Support Samsara-specific raw-body verification without altering existing `GenericWebhook` / `ThirdPartyWebhook` HMAC formats (`fn_gps_resolve_active_webhook_config` & `GpsService`).<br>- Enforce Stage 1 audit fix `ST1-01` (`skipDuplicates`) before bulk multi-page feed polling runs. |
| **`D-05` (Geotab)** | 1. Official MyGeotab API / `GetFeed` (`LogRecord`, `StatusData`, `Device`) JSON-RPC specification & cursor (`fromVersion`) continuation rules.<br>2. Official Geotab credential authentication model (database name, service username/password or sessionId/server federation redirect handling & token expiry behavior).<br>3. Official Geotab rule / exception / ignition / odometer status diagnostic mapping list.<br>4. Rate limits & federation/re-authentication semantics.<br>5. MyGeotab sandbox/demo database credentials or authorized test fixtures. | - Encrypted multi-field credential envelope (`database`, `username`, encrypted secret / session cache in Redis keyed cleanly per `integrationConfigId` + org).<br>- Distributed per-integration BullMQ poll lock + monotonic `fromVersion` cursor storage in PostgreSQL inside `runInTenantTransaction`.<br>- Strict server-redirect allowlist validation (`SSRF` protection ensuring Geotab federation server targets validated `*.geotab.com` HTTPS hosts only). |

---

## 4. Onboarding & Secret Storage Constraints Already Enforced by FleetOS

Before adding any Stage 2 adapter, the following existing repository controls must be satisfied ([gps.service.ts](./apps/api/src/gps/gps.service.ts), [security.config.ts](./apps/api/src/common/config/security.config.ts)):

1. **AEAD Encryption at Rest:** All tenant provider secrets must pass `adapter.validateCredentials(dto.credentials)` and be encrypted via `EncryptionService.encryptSecret(JSON.stringify(credentials), "${organizationId}:${providerCode}")` into `IntegrationConfig.credentialsEncrypted`, never returned in REST responses or logs.
2. **Webhook Routing Restriction (`fn_gps_resolve_active_webhook_config`):** `apps/api/prisma/migrations/20261205000006_restrict_roles_and_validate_security_definer/migration.sql` resolves webhook integration rows solely for `ACTIVE` integrations and `integration_mode <> 'SIMULATOR'` via `fleetos_auth`. Stage 2 polling-only integrations (`supportsWebhook = false`) must be rejected on `POST /api/v1/gps/webhooks/:configId` (`GpsService.ingestWebhook` checks `adapter.supportsWebhook`).
3. **Frontend Provider-Driven Onboarding UI (`D-08` — Local Unit / Component / Guard / Build Verified; Live CI & Owner Acceptance Pending):** [apps/web/src/app/integrations/page.tsx](./apps/web/src/app/integrations/page.tsx) and [gps-onboarding.ts](./apps/web/src/lib/gps-onboarding.ts) now read `credentialFields`, capability booleans, and `webhookSpec` directly from `GpsProviderCatalogView` (`GET /gps/providers`), validate fields client/server-side via shared `validateProviderCredentialValues()`, mask secret fields, explicitly separate `SIMULATOR`, `GENERIC_WEBHOOK`, and `THIRD_PARTY_WEBHOOK` workflows, and mark unimplemented Stage 2 OEM providers & protocols (`D-04`–`D-06`, `TCP_GATEWAY`/`UDP_GATEWAY`/`MQTT_GATEWAY`/`HTTP_POLL`) as **Unsupported** (`D-08` in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md)).
