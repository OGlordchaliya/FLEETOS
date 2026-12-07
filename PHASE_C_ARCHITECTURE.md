# FleetOS — Phase C Architecture

**Date:** 2026-12-07  
**Scope:** Real MapLibre GL JS Frontend Mapping, PostGIS Spatial Infrastructure (`SRID 4326` + `GiST`), Tenant-Safe Spatial Queries, Authenticated WebSocket Streaming, Historical Route Playback, and PostGIS Geofencing.

---

## 1. End-to-End Spatial Architecture

```mermaid
flowchart LR
  subgraph Web["apps/web (Next.js 15)"]
    Live["live-tracking/page.tsx"]
    GfPage["geofencing/page.tsx"]
    MapPanel["FleetMapPanel.tsx (MapLibre GL JS)"]
    MapCore["@fleetos/map-core (Style & GeoJSON Builders)"]
  end

  subgraph API["apps/api (NestJS 11, fleetos_app + RLS)"]
    GpsCtrl["GpsController (/gps/*, /gps/spatial/*)"]
    SpatialSvc["SpatialQueryService ($queryRaw + RLS)"]
    GfSvc["GeofencesService (ST_Covers / ST_DWithin + FOR UPDATE)"]
    WsGw["TelemetryGateway (/telemetry Socket.IO + RBAC)"]
  end

  subgraph DB["PostgreSQL 16 + PostGIS 3.4"]
    VL["vehicle_locations (geom geometry(Point,4326) + GiST)"]
    TE["telemetry_events (geom geometry(Point,4326) + GiST)"]
    GF["geofences (center_geom, boundary_geom Geometry(4326) + GiST)"]
    Trig["Trigger Functions (Single Source Sync from lat/lng/polygon_json)"]
  end

  Live --> MapPanel
  GfPage --> MapPanel
  MapPanel --> MapCore
  Live <-->|"REST + Socket.IO (org room)"| GpsCtrl
  Live <--> WsGw
  GfPage <-->|"/geofences"| GfSvc
  GpsCtrl --> SpatialSvc
  SpatialSvc -->|"runInTenantTransaction (fleetos_app)"| DB
  GfSvc -->|"runInTenantTransaction (fleetos_app)"| DB
  Trig -.-> VL
  Trig -.-> TE
  Trig -.-> GF
```

---

## 2. Core Architectural Guarantees

1. **Single Canonical Coordinate Source (`C-04`):** Prisma models continue writing validated scalar `latitude`, `longitude`, `center_lat`, `center_lng`, `radius_meters`, and `polygon_json`. PostgreSQL `BEFORE INSERT OR UPDATE` triggers deterministically compute and persist PostGIS geometries (`SRID 4326`) inside the same transaction so spatial indexes and scalar coordinates can never drift out of sync.
2. **Phase B Security Preservation (`C-06`, `C-12`):** All spatial SQL executes strictly inside `PrismaService.runInTenantTransaction(organizationId, ...)` under `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`) with `FORCE ROW LEVEL SECURITY` enforced on `vehicle_locations`, `telemetry_events`, `geofences`, `geofence_vehicles`, `geofence_events`, `vehicles`, and `trips`. Pre-tenant auth role `fleetos_auth` retains zero access to spatial fleet tables.
3. **WebSocket Permission & Room Isolation (`C-09`):** `TelemetryGateway` validates JWT claims (`tokenType === 'access'`, `claims.orgId === session.activeOrganizationId`), active non-suspended organization, active membership, and explicit `PermissionCode.TELEMETRY_READ` from `rolePermissions` before joining `org:${organizationId}`, and rejects cross-tenant room subscription attempts.
4. **Provider-Independent Map Layer (`C-03`):** Tile provider URLs and attribution live in `@fleetos/map-core` driven by `NEXT_PUBLIC_MAP_PROVIDER`, `NEXT_PUBLIC_MAP_STYLE_URL`, and `NEXT_PUBLIC_MAP_TILE_URL`, keeping any backend secrets out of client bundles.
5. **Visual Distinction of Simulated Data (`C-07`, `C-08`, `C-10`):** Vehicles, popups, and route playback timelines propagate `isSimulated` and `dataSource` cleanly so simulated simulator ticks are always visibly tagged and never conflated with physical hardware fixes.
