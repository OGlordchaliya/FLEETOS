# FleetOS — Real-Time Tracking & Historical Playback Design (`C-08`, `C-09`, `C-10`, `C-14`, `C-15`, `C-16`)

**Date:** 2026-12-07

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
- **Deterministic Viewport Membership & Metadata Refresh (`C-15`):** `reconcileRealtimeTelemetryUpdate()` & `mergeSnapshotWithCachedRealtime()` reject cross-tenant (`organizationId` mismatch), stale (`incomingTs < maxKnownTs`), and duplicate payloads, update existing visible vehicles incrementally, immediately remove exited vehicles while retaining high-water timestamps, trigger `350ms` debounced + coalesced `/gps/spatial/viewport` enrichment fetches for entering unknown vehicles without fabricating metadata, and preserve existing vehicles if API refreshes fail.
- **Pure React State Transitions (`C-16`):** Telemetry reconciliation, cache/ref synchronization (`vehiclesRef`, `playbackRef`, `playbackIndexRef`), debounced refresh scheduling, and playback interval completion run cleanly outside React setters via `commitVehicles()`, `commitPlayback()`, and `commitPlaybackIndex()` (verified under `<React.StrictMode>`).
- **Map Canvas Incremental Updates:** Vehicle markers update via MapLibre `GeoJSONSource.setData()` without re-initializing WebGL map instances.

## 3. Historical Route Playback (`C-10`)
- Operators filter persisted points by optional local date/time bounds (`from`/`to`), fetch paginated segments from `GET /gps/vehicles/:vehicleId/playback`, inspect start/end pins, PostGIS route length (`km`), and max speed, scrub timeline frames (`Play`/`Pause`/`Reset`, `1x`/`2x`/`4x`), and see an explicit warning notice whenever `summary.containsSimulated === true`.
