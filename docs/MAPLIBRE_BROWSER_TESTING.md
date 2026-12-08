# FleetOS — Real-Browser MapLibre Verification Guide (`C-17`)

**Last Updated:** 2026-12-08  
**Script:** [`apps/web/scripts/smoke-maplibre-browser.mjs`](../apps/web/scripts/smoke-maplibre-browser.mjs)  
**NPM Entrypoints:** `npm run smoke:maplibre` (root) · `npm run smoke:maplibre --workspace @fleetos/web`

---

## 1. Overview & Verification Architecture

Mocked `jsdom` Vitest tests (`apps/web/test/FleetMapPanel.spec.tsx`) validate React lifecycle hooks and callback contracts, but cannot execute real browser WebGL rendering, MapLibre GL v6 module workers (`maplibre-gl-worker.mjs`), map style/tile HTTP requests, or real pointer drag/resize geometry.

`apps/web/scripts/smoke-maplibre-browser.mjs` executes a real compiled Next.js production server (`next start` on an ephemeral `127.0.0.1` port) driven by a real Chromium, Google Chrome, or Microsoft Edge headless browser over the Chrome DevTools Protocol (`WebSocket` + `fetch`, zero extra npm automation dependencies).

### What the Script Verifies (18 Assertions)
1. Production server startup (`/login` health readiness) and `/live-tracking` navigation.
2. MapLibre GL canvas initialization (`canvas.maplibregl-canvas`) and active WebGL context (`webgl2` / `webgl`, non-lost context, GL renderer string).
3. MapLibre GL module worker endpoint (`GET /maplibre/maplibre-gl-worker.mjs` -> HTTP `200`, JS MIME, `> 100 KB`), generated cleanly via `prebuild` (`apps/web/scripts/sync-maplibre-worker.mjs`).
4. Map style completion (`dataset.mapLoaded === 'true'`) and tile attribution (`© OpenStreetMap contributors`).
5. Raster map tile HTTP status explicitly separated between `external-osm` (default) and `fixture-local-png` (`--local-tiles` / `FLEETOS_SMOKE_LOCAL_TILES=true`); fails if any external tile fails when running in external mode.
6. GeoJSON sources (`fleetos-vehicles`, `fleetos-geofences`, `fleetos-route`, `fleetos-route-endpoints`, `fleetos-playback-cursor`) and rendered MapLibre layers (`fleetos-vehicle-points`, `fleetos-geofences-fill`, `fleetos-route-line`, clusters, halo, endpoints).
7. Vehicle selection & XSS-safe interactive MapLibre popup (`MH12-REAL-1`, driver `Asha Patil`, trip `JNPT Port → Bhiwandi Hub`) plus historical route summary (`2.85 km`).
8. NavigationControl zoom-in progression (`mapZoom` increase and scale control update, e.g. `500 m` -> `100 m`).
9. Pointer drag pan across the canvas with numeric geographic center change (`centerMovedDelta > 0.0005` degrees).
10. Responsive `ResizeObserver` handling (`map.resize()` count increase and canvas width change when toggling viewport width `1280` -> `820`).
11. Unmount resource cleanup (navigating to `/alerts` removes `<canvas>` cleanly) plus process/temp-dir teardown.
12. Zero `Runtime.exceptionThrown` uncaught errors and zero non-`socket.io` browser console errors (and explicit count reporting for expected absent WS backend warnings when API is stubbed cleanly via CDP `Fetch`).

---

## 2. Prerequisites & Configuration

1. **Build `@fleetos/web` first** (automatically runs `sync:maplibre-worker` via `prebuild`):
   ```bash
   npm run build --workspace @fleetos/shared-types
   npm run build --workspace @fleetos/map-core
   npm run build --workspace @fleetos/web
   ```
2. **Browser Binary:** Auto-detected across standard Windows (`msedge.exe`, `chrome.exe`), Linux (`/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/bin/chromium-browser`), and macOS locations, or overridden explicitly:
   ```bash
   export FLEETOS_BROWSER_BIN="/usr/bin/google-chrome"
   ```
3. **Environment Flags & CLI Options:**
   - Default (external tile test against `https://tile.openstreetmap.org`):
     ```bash
     npm run smoke:maplibre
     ```
   - Fixture tile mode (for CI runners or airgapped environments where public OSM CDN tiles may rate-limit CI runner IPs):
     ```bash
     FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre
     # or directly:
     node apps/web/scripts/smoke-maplibre-browser.mjs --local-tiles
     ```
   - Capture screenshot artifact:
     ```bash
     node apps/web/scripts/smoke-maplibre-browser.mjs --screenshot ./smoke-output.png
     ```
   - Extended 17-route responsive presentation audit (Desktop `1280x900` + Mobile `390x844`):
     ```bash
     node apps/web/scripts/smoke-maplibre-browser.mjs --local-tiles --presentation-audit
     ```

---

## 3. GitHub Actions CI Integration

`.github/workflows/ci.yml` executes Step `13` (`Run real-browser MapLibre WebGL smoke test`) after production builds and unit tests cleanly using Ubuntu's preinstalled Chrome + SwiftShader WebGL (`--enable-webgl --use-gl=angle --use-angle=swiftshader --no-sandbox`):

```yaml
- name: Run real-browser MapLibre WebGL smoke test
  run: FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre
```

Zero production secrets or real customer tokens are required; CDP `Fetch` interception supplies deterministic auth/fleet test fixtures strictly for the isolated localhost test process.

---

## 4. Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| `Missing compiled apps/web/.next build` | `next build` has not run yet. | Run `npm run build --workspace @fleetos/web`. |
| `Missing MapLibre worker bundle` | `sync:maplibre-worker` was skipped. | Run `npm run sync:maplibre-worker --workspace @fleetos/web` (automatic on `predev`/`prebuild`). |
| `No headless Chromium/Chrome/Edge browser executable found` | Browser binary not in standard OS path. | Install Edge/Chrome/Chromium or set `FLEETOS_BROWSER_BIN`. |
| Windows sandbox blocks launching `msedge.exe` or external tiles | OS process/network sandbox prevents browser launch or OSM DNS resolution. | Run outside restricted sandboxes or use `FLEETOS_SMOKE_LOCAL_TILES=true` in CI. |
