# FleetOS — MapLibre GL JS & Provider Abstraction Implementation (`C-01`, `C-02`, `C-03`, `C-08`, `C-17`)

**Date:** 2026-12-09  
**Components:**  
- `packages/map-core/src/index.ts`  
- `apps/web/src/components/map/FleetMapPanel.tsx`  
- `apps/web/scripts/sync-maplibre-worker.mjs`  
- `apps/web/scripts/smoke-maplibre-browser.mjs`  
- `apps/web/src/app/live-tracking/page.tsx`  
- `apps/web/src/app/geofencing/page.tsx`  

---

## 1. SVG Replacement & MapLibre GL JS Integration
The previous SVG projection in `FleetMapPanel.tsx` has been completely replaced with genuine WebGL rendering via `maplibre-gl` (`^6.21.0`):
- **Map Initialization & Controls:** Instantiates `MapLibreMap` inside a client lifecycle hook with `NavigationControl` (`showCompass: true`), `ScaleControl` (`metric`), `attributionControl: { compact: true }`, and `ResizeObserver` invoking `map.resize()` across responsive containers.
- **Next.js Worker Bundle Sync (`sync-maplibre-worker.mjs`):** `apps/web/package.json` runs `predev` / `prebuild` -> `npm run sync:maplibre-worker`, copying `maplibre-gl/dist/maplibre-gl-worker.mjs` into `apps/web/public/maplibre/maplibre-gl-worker.mjs` (also copied inside `apps/web/Dockerfile` runner stage), and `configureMapLibreWorker()` calls `setWorkerUrl('/maplibre/maplibre-gl-worker.mjs')` before map initialization so module GeoJSON workers never 404 under Next.js `_next/static/chunks/`.
- **Error Handling & Cleanup:** Catches synchronous WebGL initialization exceptions into an interactive recovery panel (`Retry Map Init`), surfaces runtime tile/style `error` events cleanly, syncs any pre-selected vehicle overlay (`syncSelectedVehicleOverlay`) as soon as `load` completes, removes `Popup` overlays and `ResizeObserver` listeners, and calls `map.remove()` on unmount.
- **Zero Map Recreation on Updates:** Live telemetry, geofences, route polylines, and playback cursors update GeoJSON sources incrementally (`GeoJSONSource.setData(...)`) without destroying or recreating the underlying MapLibre canvas.
- **Reproducible Real-Browser Smoke Test (`C-17`):** `npm run smoke:maplibre` executes `apps/web/scripts/smoke-maplibre-browser.mjs` against a compiled `next start` server using headless Chromium/Chrome/Edge WebGL: external OSM (`68/68` tiles HTTP `200`, WebGL 2.0, worker `200` `524,030` bytes, popup, `2.85 km` playback, `500 m -> 100 m` zoom, pan delta `0.001952`, resize `630 -> 755`, `/alerts` unmount cleanup) and `FLEETOS_SMOKE_LOCAL_TILES=true` (`67/67` PNG tiles HTTP `200`, pan delta `0.00193`, zero uncaught/non-tile errors) locally and in CI Runs `48230297702` & `48231635852` Step `13` (preserving `48120131310`). See [docs/MAPLIBRE_BROWSER_TESTING.md](./docs/MAPLIBRE_BROWSER_TESTING.md).

## 2. Vehicle Markers, Native Clustering & XSS-Safe Popups
- **Clustered Vehicle Source (`fleetos-vehicles`):** Uses MapLibre GeoJSON clustering (`cluster: true`, `clusterMaxZoom: 13`, `clusterRadius: 48`) with step-scaled cluster circles and counts. Clicking any cluster resolves `getClusterExpansionZoom(clusterId)` and eases smoothly (`map.easeTo`).
- **Status-Coded Vehicle Pins & Labels:** Distinct colors mark live `ONLINE` hardware (`#10b981`), `ONLINE` simulator ticks (`#f59e0b`), `STALE` (`#fb923c`), and `OFFLINE`/`UNCONFIGURED` (`#ef4444`), paired with registration number labels and selected halo ring.
- **XSS-Safe DOM Popups (`buildVehiclePopupNode`):** Uses safe DOM node creation (`textContent`, never `innerHTML`) displaying registration number, vehicle type, connection status, real vs `SIMULATED TELEMETRY` classification, `[lat, lng]`, speed, updated timestamp, driver name (when assigned), and active trip summary (when present) without inventing missing fields.

## 3. Provider Abstraction, Attribution & Usage Restrictions (`@fleetos/map-core`)
Map style/tile selection is externalized in `resolveMapStyleConfig()` via public client env variables (`NEXT_PUBLIC_MAP_PROVIDER`, `NEXT_PUBLIC_MAP_STYLE_URL`, `NEXT_PUBLIC_MAP_TILE_URL`). `isSafePublicMapUrl()` restricts URLs to `http(s)://` and blocks accidental secret query/token patterns (`sk.`, `secret=`, `private_key=`).

| Provider Key | Default / Requirement | Attribution | Usage & Terms Restrictions |
|---|---|---|---|
| `maplibre_osm` *(default)* | Style Spec v8 raster (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`) or custom `NEXT_PUBLIC_MAP_STYLE_URL` | `© OpenStreetMap contributors` | OpenStreetMap Foundation Tile Usage Policy prohibits bulk scraping/heavy commercial load without self-hosted or commercial vector tile hosting. |
| `mapbox` | Requires valid public `NEXT_PUBLIC_MAP_STYLE_URL`; falls back cleanly to OSM if omitted | `© Mapbox © OpenStreetMap contributors` | Requires Mapbox account & ToS compliance; never ship private `sk.*` tokens in frontend code. |
| `google_maps` | Requires Google Maps Tiles adapter/style URL; falls back cleanly to OSM if omitted | `© Google` | Governed by Google Maps Platform Terms; MapLibre alone does not supply commercial map tiles. |
