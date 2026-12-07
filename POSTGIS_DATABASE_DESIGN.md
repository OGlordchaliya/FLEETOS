# FleetOS — PostGIS Spatial Database Design (`C-04`, `C-05`, `C-06`)

**Date:** 2026-12-07  
**Migration:** `apps/api/prisma/migrations/20261207000001_postgis_spatial_infrastructure/migration.sql`  
**Rollback Script:** `infra/scripts/rollback-postgis-phase-c.sql`

---

## 1. Spatial Extension, SRID Selection & Single Source of Truth
- **Extension:** `CREATE EXTENSION IF NOT EXISTS "postgis";` (verified targeting PostgreSQL 16 + PostGIS 3.4).
- **SRID `4326` (WGS 84):** Selected natively for all spatial geometry columns because GNSS/GPS hardware emits WGS 84 latitude/longitude degrees, matching GeoJSON `[lng, lat]` directly while enabling accurate spheroidal distance/area meters via `::public.geography` casts without regional UTM projection lock-in.
- **Zero Coordinate Drift Strategy (DB Triggers):** Prisma application code continues inserting/updating canonical `latitude`, `longitude`, `center_lat`, `center_lng`, `radius_meters`, and `polygon_json`. PostgreSQL `BEFORE INSERT OR UPDATE` triggers deterministically compute:
  - `vehicle_locations.geom` (`geometry(Point, 4326)`) via `fn_sync_lat_lng_point_geom()`
  - `telemetry_events.geom` (`geometry(Point, 4326)`) via `fn_sync_lat_lng_point_geom()`
  - `geofences.center_geom` (`geometry(Point, 4326)`) and `geofences.boundary_geom` (`geometry(Geometry, 4326)`) via `fn_sync_geofence_geom()`, supporting both `CIRCLE` (geodesic `ST_Buffer(..., radius_meters)`) and `POLYGON` (auto-closed `ST_MakePolygon` + `ST_MakeValid` + `ST_PointOnSurface`).
  Because triggers execute atomically inside the same transaction, scalar coordinates and spatial geometries cannot diverge.

## 2. Spatial Indexes (`USING GIST`)
| Index Name | Table | Indexed Expression | Accelerated Queries |
|---|---|---|---|
| `vehicle_locations_geom_gist_idx` | `vehicle_locations` | `USING GIST ("geom")` | Viewport bbox intersections (`&& ST_MakeEnvelope`), polygon containment (`ST_Covers`). |
| `vehicle_locations_geog_gist_idx` | `vehicle_locations` | `USING GIST ((("geom")::public.geography))` | Spheroidal meter radius queries (`ST_DWithin`) and geodesic distance sorting. |
| `telemetry_events_geom_gist_idx` | `telemetry_events` | `USING GIST ("geom")` | Spatial telemetry history lookups. |
| `geofences_boundary_geom_gist_idx` | `geofences` | `USING GIST ("boundary_geom")` | Geofence viewport & spatial containment joins. |
| `geofences_center_geom_gist_idx` | `geofences` | `USING GIST ("center_geom")` | Geofence proximity & map centering lookups. |

## 3. Multi-Tenant Security Preservation & Safe Rollback
- All spatial tables retain `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` from Phase B (`migrations 0004–0006`).
- `SpatialQueryService` and `GeofencesService` run exclusively through `PrismaService.runInTenantTransaction(organizationId, ...)` on restricted role `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`) with bound `$queryRaw` parameters. `fleetos_auth` retains zero table access to spatial fleet/telemetry tables.
- Reversal without data loss is provided in `infra/scripts/rollback-postgis-phase-c.sql` (drops triggers, trigger functions, GiST indexes, and spatial columns cleanly while retaining canonical lat/lng coordinates and Phase B RLS).
