# FleetOS — Real-Time Tracking & Historical Playback Design (`C-08`, `C-09`, `C-10`)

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
6. `TelemetryProcessorService.emitPostCommitEffects` broadcasts `telemetry:update` strictly after DB transaction commit to `org:${organizationId}`.

## 2. Frontend Connection Lifecycle & Out-of-Order Guard (`live-tracking/page.tsx`)
- Tracks connection state (`connected`, `reconnecting`, `disconnected`) cleanly via `socket.io-client`.
- Re-hydrates vehicle snapshot silently upon Socket.IO reconnection so missed updates during temporary network drops are restored cleanly.
- `applyRealtimeTelemetryUpdate()` compares `new Date(update.recordedAt).getTime()` against the vehicle's current `telemetry.recordedAt`, discarding delayed out-of-order WebSocket frames before updating React state.
- Vehicle markers update incrementally via MapLibre `GeoJSONSource.setData()` without re-initializing WebGL map instances.

## 3. Historical Route Playback (`C-10`)
- Operators filter persisted points by optional local date/time bounds (`from`/`to`), fetch paginated segments from `GET /gps/vehicles/:vehicleId/playback`, inspect start/end pins, PostGIS route length (`km`), and max speed, scrub timeline frames (`Play`/`Pause`/`Reset`, `1x`/`2x`/`4x`), and see an explicit warning notice whenever `summary.containsSimulated === true`.
