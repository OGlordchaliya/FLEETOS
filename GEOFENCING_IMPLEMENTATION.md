# FleetOS — PostGIS Geofencing Implementation (`C-11`)

**Date:** 2026-12-07

## 1. Storage & Spatial Operations (`apps/api/src/geofences/*`)
- **Supported Shapes:**
  - `CIRCLE`: `center_lat`, `center_lng`, `radius_meters` (`10m..500,000m`), materialized in PostGIS as `center_geom` (`Point, 4326`) and geodesic 32-vertex `boundary_geom` (`ST_Buffer(center_geom::geography, radius_meters)`).
  - `POLYGON`: `polygon_json` (>= 3 distinct valid WGS 84 vertices validated cleanly in `GeofencesService.validateShapeGeometry()`), materialized in PostGIS via closed `ST_MakePolygon` + `ST_MakeValid` + `ST_PointOnSurface`.
- **APIs (`GeofencesController`):**
  - `GET /geofences` (`GEOFENCES_READ`): list tenant geofences and assigned vehicle IDs.
  - `POST /geofences` (`GEOFENCES_WRITE`): create circular or polygon geofence.
  - `PATCH /geofences/:id` (`GEOFENCES_WRITE`): edit name, zoneType, shapeType, coordinates/vertices, or enable/disable status cleanly with trigger recomputation and `GEOFENCE_UPDATED` audit logging.
  - `POST /geofences/:id/vehicles` (`GEOFENCES_WRITE`): associate active non-archived tenant vehicles.
  - `GET /geofences/events` (`GEOFENCES_READ`): retrieve ordered entry/exit transitions.
  - `DELETE /geofences/:id` (`GEOFENCES_WRITE`): delete tenant geofence cleanly.
  - `GET /gps/spatial/geofences/:geofenceId/vehicles` (`TELEMETRY_READ`): classify active tenant vehicles `inside` vs `outside` using PostGIS `ST_DWithin` / `ST_Covers`.

## 2. Anti-Flap State Transition & Duplicate Prevention (`GeofencesService.evaluateTelemetryPoint`)
When executed against PostgreSQL/PostGIS (`tx.$queryRaw` inside `runInTenantTransaction`):
1. Acquires row-level lock (`FOR UPDATE OF gv`) on active enabled `geofence_vehicles` rows matching the vehicle to prevent concurrent telemetry deliveries from emitting duplicate transitions.
2. Evaluates spatial membership directly inside PostGIS:
   - `CIRCLE`: exact geodesic `ST_DWithin(point::geography, g.center_geom::geography, g.radius_meters)`
   - `POLYGON`: `ST_Covers(g.boundary_geom, point)`
3. Emits `ENTER` / `EXIT` events and updates `geofence_vehicles.last_inside` **only** when `is_inside !== last_inside`, accompanied by minute-bucketed deduplicated alerts (`geofence:${geofenceId}:${vehicleId}:${eventType}:${minute}`).
4. Preserves pure TypeScript spatial helper evaluation (`geofence-geometry.ts`) as fallback cleanly inside Prisma-mocked unit tests lacking `$queryRaw`.

## 3. Frontend Visualization & Management (`apps/web/src/app/geofencing/page.tsx`)
- Embeds interactive MapLibre GL `FleetMapPanel` rendering all active & inactive geofence fills/outlines/labels alongside real-time vehicle positions.
- Provides switching between `CIRCLE` and `POLYGON` forms, inline Edit & Enable/Disable controls, single-click vehicle assignment, and live `PostGIS Check` inspection showing counts of vehicles currently inside vs outside each zone.
