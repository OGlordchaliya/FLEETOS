# FleetOS — Phase D Known Limitations & Explicit Non-Claims

**Last Updated:** 2026-12-30  
**Purpose:** Maintain complete engineering transparency by explicitly listing every technical boundary, host limit, unverified external dependency, and deferred scope item at Phase D engineering closure.

---

## 1. External Hardware & Commercial Vendor Integrations (`BLOCKED`)
1. **Teltonika Physical Hardware (`D-06`):** `TeltonikaCodec8ProtocolAdapter` (`0x08` & `0x8E`) and `TcpTelemetryGateway` are implemented and verified against crafted binary Codec 8/8E loopback vectors (`teltonika-tcp-gateway.spec.ts` `11/11`). Physical GPS tracker model selection, firmware IO table verification, cellular APN behavior, and the 10-step live hardware bench test (`HARDWARE_ONBOARDING_SPEC.md`) have **not** been executed.
2. **Non-Teltonika Trackers (`GT06`, `UDP_TRACKER_BINARY`, `MQTT_GENERIC`):** Explicitly blocked by `BlockedProtocolAdapter` (`BadRequestException`); no decoder or listener runtime exists for these protocols yet.
3. **Samsara (`D-04`) & MyGeotab (`D-05`):** Cloud polling, session renewal, pagination, and webhook HMAC logic are verified against mock HTTP transport (`samsara-adapter.spec.ts` `8/8`, `geotab-adapter.spec.ts` `7/7`, `oem-sync-security.spec.ts` `8/8`). Neither integration has been tested against a live Samsara sandbox org or live MyGeotab test database.
4. **Geotab `heading` Field:** MyGeotab `LogRecord` does not emit vehicle heading; `GeotabGpsAdapter` sets `heading: null` rather than fabricating coordinates or angles.

## 2. Deployed Infrastructure, Security & Malware Boundaries
5. **Cloud L4 TLS/mTLS Proxy & Live Staging (`M-06`, `M-05`):** Native `node:tls` TLS `1.2+`/mTLS, X.509 validation, Option A hot-reload policy immutability, serialized `restartListener()`/drain/rollback, and server-side negative client rejection are verified on loopback sockets (`teltonika-tcp-gateway.spec.ts` `11/11`). Cloud NLB/Envoy/HAProxy termination, real CA/PKI secret rotation, private APN firewall rules, and external OWASP penetration testing (`M-05`) have not been executed.
6. **Live ClamAV Daemon (`F-05` / `AUDIT-NEW-22`) & Cloud KMS (`AUDIT-NEW-23`):** Malware scanning (`AV_SCANNER=clamav`) and Cloud KMS key binding fail closed when unconfigured/unavailable in staging; neither live `clamd` nor cloud CMK operations have been executed outside CI/unit mocks.
7. **Live SMTP & AI Provider (`K-01`, `H-01`):** Outbound TLS SMTP relay and live external LLM keys remain unverified outside tests/mock relays.

## 3. Supply-Chain & Local Host Constraints
8. **Mobile Dependency Advisories (`AUDIT-NEW-31`):** `@fleetos/mobile` retains high build/bundler transitive advisories in `tar@7.5.24` (`@expo/cli`) and `image-size@1.2.1` (`metro`), keeping `dependency-audit` and `release-gate` strictly **`BLOCKED`** (`exit 1`) because resolving them cleanly requires upgrading Expo SDK 53 (`RN 0.79.2`) to Expo 58+ (`RN 0.89.1`) and installing missing `expo-router` transitive peers (`query-string`). Native Android/iOS builds cannot run locally (`java`/`adb`/`gradle`/`xcodebuild`/`eas` `NOT_INSTALLED`).
9. **Local Windows Workstation (`B-12`):** Lacks `docker`, `psql`, `redis-server`, and MinIO; **27 integration tests (`10` files) skip locally** and execute inside Ubuntu GitHub Actions containers (`postgis/postgis:16-3.4`, `redis:7-alpine`, `chainguard/minio`), where all **`27/27`** passed in **Run `#67`**.

## 4. Architecture & Scope Constraints
10. **In-Process OEM Sync Lock:** `GpsService.syncIntegrationTelemetry()` serializes concurrent syncs per `integrationConfigId` within a single API instance via `activeSyncConfigs` (`ConflictException`). Multi-instance distributed lock coordination across scaled API replicas belongs to cloud deployment/Phase M scaling (`M-06` / `L-02`).
11. **Single Physical Telemetry Adapter Runtime:** `TcpTelemetryService` implements a Teltonika Codec 8/8E listener disabled by default (`TCP_INGEST_ENABLED=false`). High-volume multi-thousand-device fleet benchmarks (`L-02`–`L-04`) belong to Phase L/M load qualification.
12. **Explicit Exclusions Preserved:** Remote vehicle locking/immobilization (`SCOPE-LOCK-01` `DEFERRED`, `0` code) and new Phase E feature expansion (`NOT STARTED / FROZEN`) remain unimplemented.
