# FleetOS — Real-Time Tracking & Historical Playback Design (`C-08`, `C-09`, `C-10`, `C-14`, `C-15`, `C-16`, `C-19`, `C-20`)

**Date:** 2026-12-09

## 1. WebSocket Authorization & Room Isolation (`TelemetryGateway` — `/telemetry`)
`apps/api/src/gps/telemetry.gateway.ts` enforces zero-trust WebSocket handshakes:
1. Extracts Bearer/auth JWT and verifies signature + claims (`tokenType === 'access'`, `sub`, `sid`, `orgId`).
2. Looks up active session via restricted `fleetos_auth` (`PrismaService.verifyAccessSessionById`) and enforces:
   - Session exists, `revokedAt === null`, `expiresAt > now`, `user.status === ACTIVE`.
   - `session.activeOrganizationId === claims.orgId` (blocks stale/cross-org token mismatch).
3. Inside `runInTenantTransaction(session.activeOrganizationId, ...)`, verifies:
   - Active membership (`status === ACTIVE`) and organization (`status !== SUSPENDED`).
   - Explicit RBAC role permission `PermissionCode.TELEMETRY_READ` in `role.permissions` (roles such as `DRIVER` or `ACCOUNTANT` lacking `TELEMETRY_READ` are disconnected immediately).
4. Binds verified `{ userId, organizationId }` to `client.data` and joins only `org:${session.activeOrganizationId}`.
5. `@SubscribeMessage('telemetry:subscribe')` strictly validates that any client-requested `organizationId` equals `client.data.organizationId`, disconnecting and throwing `WsException` on cross-tenant subscription attempts.
6. `TelemetryProcessorService.emitPostCommitEffects` emits `telemetry:update` (tagged with `{ ...telemetry, organizationId }`) strictly after DB transaction commit to `org:${organizationId}`.

## 2. Frontend Connection Lifecycle, Viewport Sync & Pure State Reconciliation (`live-tracking/page.tsx`)
- **Viewport-Decoupled Socket Lifecycle (`C-14`):** Socket.IO connection `useEffect` depends strictly on `[commitVehicles, session?.accessToken, session?.activeOrganization.id]` while ref-backed state (`viewportBoundsRef`, `viewportModeRef`, `loadSnapshotRef`, `scheduleDebouncedRefreshRef`, `apiCallRef`) keeps pan/zoom/filter interactions from tearing down or recreating sockets. Cleanup unregisters every listener (`socket.off`, `socket.io.off`) and calls `socket.disconnect()`, `connect_error` auth failures disconnect unauthorized sockets & refresh session once, and org switches clear all caches and drop prior-epoch HTTP responses.
- **Deterministic Viewport Membership, Hard-Bounded Retention & Strict Tenant Validation (`C-15`, `C-19`, `C-20`):** `TelemetryRetentionStore` (`createTelemetryRetentionStore`, `MAX_CACHED_TELEMETRY_ENTRIES = 500`, `MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000`) enforces unconditional pure-LRU hard bounds in `apps/web/src/lib/telemetry-state.ts` (zero auxiliary unbounded sets/maps and zero global cross-vehicle timestamp floors, so earlier valid timestamps for unrelated or new vehicles are never suppressed), ingests snapshot timestamps per-vehicle chronologically, preserves `currentVehicles` newer telemetry across snapshots, tracks scalar `SnapshotRequestToken` (`organizationEpoch` + `exitRevision`) via `beginSnapshotRequest()` / `mergeSnapshotWithMeta()` so pre-exit HTTP snapshots cannot resurrect exited vehicles even after double-cache eviction (while `loadSnapshot` triggers a single bounded post-exit convergence refresh via `queuedSilentRefreshRef`), drops unknown outside-viewport frames without caching, and resets all tenant state on `clear()`. `reconcileRealtimeTelemetryUpdate()` validates `isValidOrganizationId()` before any state or cache update (rejecting missing, `null`, empty, whitespace, invalid-format, and cross-tenant `organizationId` frames when `expectedOrganizationId` is set), rejects stale/duplicate packets per vehicle, triggers `350ms` debounced/coalesced `/gps/spatial/viewport` refreshes without fabricating metadata, and preserves existing vehicles on API failure.
- **Pure React State Transitions (`C-16`):** Telemetry reconciliation, cache/ref synchronization (`vehiclesRef`, `playbackRef`, `playbackIndexRef`), debounced refresh scheduling, and playback interval completion run cleanly outside React setters via `commitVehicles()`, `commitPlayback()`, and `commitPlaybackIndex()` (verified under `<React.StrictMode>`).
- **Map Canvas Incremental Updates:** Vehicle markers update via MapLibre `GeoJSONSource.setData()` without re-initializing WebGL map instances.

## 3. Historical Route Playback (`C-10`)
- Operators filter persisted points by optional local date/time bounds (`from`/`to`), fetch paginated segments from `GET /gps/vehicles/:vehicleId/playback`, inspect start/end pins, PostGIS route length (`km`), and max speed, scrub timeline frames (`Play`/`Pause`/`Reset`, `1x`/`2x`/`4x`), and see an explicit warning notice whenever `summary.containsSimulated === true`.
