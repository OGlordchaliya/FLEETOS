# FleetOS — Phase D Stage 2 Security Final Report

**Date:** 2026-12-21  
**Verdict:** Code-level Stage 2 controls implemented & verified; **production internet deployment requires infrastructure controls listed in Section 3**.

## 1. Implemented & Verified Controls
| Control | Status | Evidence |
|---|---|---|
| Raw TCP disabled by default (`TCP_INGEST_ENABLED=false`) | **Implemented & Tested** | `teltonika-tcp-gateway.spec.ts` |
| Production non-loopback raw TCP refuse guard (`TCP_INGEST_TLS_TERMINATED_EXPLICITLY`) | **Implemented & Tested** | `tcp-telemetry.service.ts` + `teltonika-tcp-gateway.spec.ts` (CI Run `#47` green) |
| Tenant isolation & `FORCE RLS` (`29` tables) + `fn_gps_resolve_tcp_device_by_imei` (`fleetos_auth` only, `42501` deny on `fleetos_app`, ambiguous IMEI fail-closed) | **CI-Verified** | CI Runs `#46` (`50646048166`) & `#47` (`50658901422`) Steps `14` & `16` |
| AES-256-GCM credential encryption (`${orgId}:${providerCode}` AAD) | **Verified** | `integration-onboarding.spec.ts` (`SAMSARA`, `GEOTAB`, `GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK`), `oem-sync-security.spec.ts` |
| Secret-free `sync_cursor_json`, redacted errors & audit logs | **Verified** | `oem-sync-security.spec.ts`, `samsara-adapter.spec.ts`, `geotab-adapter.spec.ts` |
| OEM pagination cursor / version sanitization & failed-sync rollback safety | **Implemented & Tested** *(2026-12-21 pass)* | `sanitizeSamsaraCursor()` (`<= 2048` chars, control-char/non-string block), `sanitizeGeotabVersion()` (`<= 64` hex chars only), `samsara-adapter.spec.ts` (`6` tests), `geotab-adapter.spec.ts` (`5` tests), `oem-sync-security.spec.ts` (`3` tests) |
| SSRF / cleartext / redirect domain allowlists (`*.samsara.com`, `*.geotab.com`) | **Verified** | `samsara-adapter.spec.ts`, `geotab-adapter.spec.ts` |
| Webhook HMAC-SHA256 (`base64Decode` for Samsara, `timingSafeEqual`, skew window, atomic `webhook_receipts` replay table) | **Verified** | `samsara-adapter.spec.ts`, `webhook-security.spec.ts`, CI Run `#47` |
| TCP frame/preamble/CRC/Luhn/rate/connection/buffer bounds + post-durability dedup/ACK | **Verified** | `teltonika-tcp-gateway.spec.ts` (`7/7`) |
| Zero remote vehicle lock/immobilization commands (`SCOPE-LOCK-01`) | **Verified** | Repo-wide search (`0` implementations) |

## 2. Live Production Dependency Audit (`npm audit --omit=dev`, 2026-12-21)
- **Totals:** `info: 0` | `low: 0` | `moderate: 32` | **`high: 3`** | **`critical: 0`** | `total: 35`
- **`@fleetos/api` exposure:** **`0` high / `0` critical production advisories.** All 3 high advisories sit strictly inside build-time web/mobile tooling dependencies.

| Package | Installed | Severity | Advisories | Dependency Path | Runtime Exposure | Patch / Reason Not Blindly Overridden |
|---|---|---|---:|---|---|---|
| `image-size` | `1.2.1` | High | `2` (`GHSA-5p2g-fcmc-qvqq`, `GHSA-w3rx-r6r6-pgpr` — JXL/HEIF & ICNS DoS loops) | `@fleetos/mobile > react-native@0.79.2 > @react-native/community-cli-plugin@0.79.2 > metro@0.82.5 > image-size@1.2.1` | Mobile/Metro build-time only (`0` API/web runtime) | Fixed in `2.x` (major breaking change); defer to dedicated RN/Expo upgrade with Metro regression test. |
| `tar` | `7.5.24` | High | `22` (symlink escape, PAX header forgery, OOM/zstd DoS; `<= 8.0.1`) | `@fleetos/mobile > expo@53.0.27 > @expo/cli@0.24.24 > tar@7.5.24` | Expo CLI build-time only (`0` API/web runtime) | Fixed in `8.x` (major breaking change); defer to dedicated Expo CLI upgrade. |
| `postcss` | `8.4.31` & `8.4.49` | High | `4` (`GHSA-qx2v-qp2m-jg93`, `GHSA-6g55-p6wh-862q`, `GHSA-fxqj-rqcc-2cmp`, `GHSA-r28c-9q8g-f849` — `</style>` XSS & `.map` disclosure; `<= 8.5.22`) | `@fleetos/web > next@15.5.31 > postcss@8.4.31`; `@fleetos/mobile > expo@53.0.27 > @expo/metro-config@0.20.18 > postcss@8.4.49` | Build-time CSS pipeline only (does not parse untrusted runtime CSS) | `npm audit` recommends `next@16.5.3` (`isSemVerMajor: true`); evaluate `overrides` (`postcss@^8.5.23`) or `next@16` upgrade in dedicated web/mobile maintenance window. |

## 3. Deployment & Infrastructure Blockers (Not Code-Fixable Alone)
1. **TLS/mTLS Proxy Termination & Firewall ACLs:** `TcpTelemetryService` speaks raw TCP; do **not** expose directly to the public internet. Terminate TLS/mTLS (e.g., HAProxy/Envoy/NLB) or isolate behind a private cellular APN/VPN before setting `TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true`.
2. **IMEI Spoofing Risk:** Raw IMEI handshakes alone are spoofable on untrusted networks; compensate via private APN, VPN, mTLS client certs, or source-IP allowlists.
3. **Cross-Pod Rate Limiting & Redis Hardening:** In-memory per-socket rate limiting protects single pods; pair with L4 proxy connection caps and TLS Redis in production.
4. **Dependency, Container & External Assessment Gates (`M-05`, `F-05`):** The `3` high build-time advisories above, Trivy container image scanning, ClamAV malware scanning, Cloud KMS key rotation, and external OWASP API Top-10 pentest remain open release gates.
5. **External Vendor Security Testing:** Live Samsara (`D-04`) and MyGeotab (`D-05`) sandbox security/rotation flows await vendor credentials.
