# FleetOS — TLS/mTLS Listener Restart Reliability Verification (`AUDIT-NEW-35` & `AUDIT-NEW-36`)

**Report Date:** 2026-12-29  
**Code & Live CI Baseline:** Commit `bf1b731a2260a8c7463c48449dfe9eb0e39a8af1` (`main`, `OGlordchaliya/FLEETOS`) — **GitHub Actions Run `#66` (`52573280130`)** (`app-verify` `162670704536` `27/27` live specs + `0` errors + `M-01`)  
**Scope:** Listener startup, hot certificate reload (`AUDIT-NEW-35`), serialized controlled restart, pre-bind overlap, socket draining, same-port rollback, application shutdown abort safety, and `/health/ready` accuracy (`AUDIT-NEW-36`).

---

## 1. Root Cause Addressed (`AUDIT-NEW-36`)

While `AUDIT-NEW-35` fixed TLS/mTLS policy-transition immutability (forbidding hot-reload transitions across `TLS-only <-> mTLS` and stopping CA-only mTLS inference), ZIP29 inspection identified restart reliability flaws in `TcpTelemetryService.restartListener()` and `TcpTelemetryGateway.close()`:
1. **Unconditional Pre-Close Outage Risk:** `restartListener()` always tore down the active `gateway` before attempting `startListener(candidate)`, causing unnecessary downtime even on overlap-capable targets (`port: 0` or different `host`/`port`) and leaving `listening: false, state: 'error'` if replacement failed on the same port despite a healthy prior config.
2. **Missing Restart Serialization Lock:** Concurrent calls to `restartListener()` / `restartFromEnv()` could interleave socket teardown and `startListener()` binding.
3. **Abrupt Client Socket Destruction on Drain:** `TcpTelemetryGateway.close()` called `sock.destroy()` immediately on all `activeSockets` instead of giving in-flight frames a bounded graceful drain (`sock.end()` + `drainTimeoutMs` wait before forced `destroy()`).
4. **No Mid-Restart Shutdown Cancellation:** Calling `onModuleDestroy()` while `restartListener()` was awaiting `listen()` could orphan a newly bound socket.
5. **Incomplete Readiness Breakdown:** `/health/ready` `tcpIngest` lacked explicit `validated`, `operationallyReady`, and `lastRestartStatus` visibility distinguishing configured vs. validated vs. active vs. BullMQ-backed operational readiness.

---

## 2. Implemented Architecture & Fail-Closed Lifecycle (`bf1b731`)

| File | Key Symbol(s) | Behavior Implemented |
|---|---|---|
| [tcp-telemetry-gateway.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/tcp-telemetry-gateway.ts) | `close({ drainTimeoutMs })`, `getActiveConnectionCount()`, `reloadTlsCertificates()`, `validateTlsMaterial()` | Closes listening server immediately to block new handshakes while issuing `sock.end()` across active sockets for bounded graceful draining (default `150ms`, max `5_000ms`) before force-destroying stragglers; surfaces server `srv.close()` errors cleanly; retains strict `AUDIT-NEW-35` Option A policy guards (`requestCert === true`, `x509.checkPrivateKey()`, leaf & CA validity). |
| [tcp-telemetry.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/tcp-telemetry.service.ts) | `restartListener()`, `executeRestartTransition()`, `restartFromEnv()`, `onModuleDestroy()`, `getStatus()` | 1. **Pre-validates** `candidate` config & X.509 material before entering restart state.<br>2. **Serializes restarts** via `restartInFlight` (`throws 'TCP telemetry listener restart already in progress.'` on concurrent calls).<br>3. **Overlap pre-bind** (`port === 0` or distinct `host`/`port`): binds replacement BEFORE closing `previous` (`listening: true, state: 'active'` preserved cleanly on replacement bind error with zero drop).<br>4. **Same fixed `host:port`:** transitions `state = 'restarting'`, drains/closes `previous`, attempts `startListener(candidate)` — if activation fails, automatically **rolls back to `previousConfig`** when safe (`lastRestartStatus = 'rolled_back'`), or fails closed (`state = 'error', listening: false, validated: false, operationallyReady: false`, ZERO plaintext fallback) if the port cannot be rebound.<br>5. **Mid-restart `onModuleDestroy()`:** awaits `activeRestartPromise`, aborts cleanly with zero orphan servers. |
| [health.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/health/health.service.ts) | `getTcpIngestReadiness()`, `TcpIngestHealthReport` | Exposes `configured`, `validated`, `active`, `verified`, `operationallyReady`, `policySynchronized`, `lastRestartStatus`, and `lastError`. Degrades `/health/ready` to **HTTP `503`** during `'restarting'`, `'unavailable'`/`'error'`, expired leaf cert, mTLS policy drift (`mtlsConfigured && !mtlsEnabled`), OR when `queueDriver === 'bullmq' && !redisHealthy` (`operationallyReady: false` while still reporting socket truth `listening: true, active: true`). |

### Expected Operational Downtime Note
- **Overlap-capable restarts** (ephemeral port or staged blue/green port switch): Replacement server binds and verifies TLS before swapping `this.gateway` and draining the prior listener — **zero gap in listener port availability** (client connections migrate on reconnect).
- **Same fixed `host:port` restarts** (single OS socket without `SO_REUSEPORT`): Requires draining/closing the bound socket (`drainTimeoutMs`, default `150ms`) before rebinding the replacement TLS/mTLS server on the identical `host:port`. Expect brief sub-second reconnect downtime (`<= 150ms` drain + TLS bind), during which `/health/ready` explicitly reports `status: 'restarting'`, `active: false`, `operationallyReady: false` (`HTTP 503`), and automatic rollback restores `previousConfig` if replacement activation throws cleanly.

---

## 3. Verified Regression Evidence (`teltonika-tcp-gateway.spec.ts` `10/10` + `health.service.spec.ts` `8/8` in `task-9164`)

Every required scenario in Section 4.6 executed cleanly against real `node:tls` listeners and X.509 certificates:

1. **Initial TLS-only & CA-present non-mTLS safety:** Starts with `tlsEnabled: true, mtlsEnabled: false` even when `ca` exists if `requestCert !== true`.
2. **Initial mTLS startup:** Enforces `requestCert: true, rejectUnauthorized: true`.
3. **Valid cert & CA hot-reload:** `reloadTlsCertificates()` swaps cert/key & CA (`ca1 -> ca1+ca2 -> ca2`) without dropping active listener.
4. **Post-rotation handshake proof:** Fresh `tls.connect` handshakes observe changed `peer.fingerprint256` and `peer.serialNumber`.
5. **TLS-only -> mTLS policy enforcement via controlled restart:** Hot-reload rejects `TLS-only -> mTLS` cleanly; `restartFromEnv()` activates mTLS enforcement on wire (`peer did not return a certificate` rejected cleanly).
6. **mTLS downgrade prevention:** Hot-reload `mTLS -> TLS-only` explicitly throws cleanly without lowering enforcement.
7. **Overlap-mode failed restart (`host: '203.0.113.250', port: 0` & occupied `EADDRINUSE` port):** Throws error, sets `lastRestartStatus: 'failed'`, and **preserves prior active mTLS listener serving live telemetry uninterrupted**.
8. **Invalid replacement cert / key mismatch / invalid or expired CA:** Rejected in pre-validation BEFORE closing active listener (`listening: true, state: 'active'`).
9. **Same fixed-port `EADDRINUSE` hijack + rollback failure & recovery:** Fails closed cleanly (`listening: false, state: 'error', validated: false, operationallyReady: false`, ZERO plaintext fallback, `/health/ready` `503`), then recovers via `restartListener()` once port frees.
10. **Same fixed-port automatic rollback on non-bind activation error:** Automatically restores prior mTLS configuration (`lastRestartStatus: 'rolled_back', operationallyReady: true`), verified by live mTLS handshake on the same port.
11. **Existing listener shutdown failure:** Surfaces `Simulated socket close EIO`, halts restart safely in `state: 'error'`, preventing a blind conflicting bind.
12. **Concurrent restart requests:** Second concurrent `restartListener()` immediately rejects (`already in progress`) while first completes cleanly (`restartInProgress: false`).
13. **Open client connection draining:** Connected mTLS client (`activeConnections >= 1`) drains gracefully (`sock.end()` + `drainTimeoutMs: 50`) to `activeConnections: 0` during controlled same-port restart.
14. **Readiness during restart, outage & after recovery (`health.service.spec.ts` `8/8`):** Verifies `'restarting'` -> `503`, failed `'error'` -> `503`, mTLS drift -> `503`, BullMQ Redis outage -> `operationallyReady: false` & `503`, and healthy synchronized mTLS -> `200 ready`.
15. **Corrected negative mTLS methodology:** Client trusts legitimate `caCert`, sends `untrustedCliCert` signed by `Rogue-CA`, proving server-side X.509 rejection (`UNABLE_TO_VERIFY_LEAF_SIGNATURE` / `SELF_SIGNED_CERT_IN_CHAIN` / `peer did not return a certificate`) with `resolveDeviceByImei` invoked `0` times.
16. **Application shutdown during in-flight restart:** `onModuleDestroy()` waits on and aborts `midShutdownRestart`, leaving zero orphan sockets (`state: 'disabled', listening: false`).
