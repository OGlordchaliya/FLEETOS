import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const TEST_ORG_ID = '11111111-1111-4111-8111-111111111111';
const TEST_VEH_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const TEST_VEH_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

const ALL_ORG_PERMISSIONS = [
  'org:read',
  'org:manage',
  'users:read',
  'users:manage',
  'billing:read',
  'billing:manage',
  'vehicles:read',
  'vehicles:write',
  'drivers:read',
  'drivers:pii:read',
  'drivers:write',
  'trips:read',
  'trips:write',
  'trips:self:update',
  'telemetry:read',
  'geofences:read',
  'geofences:write',
  'fuel:read',
  'fuel:write',
  'maintenance:read',
  'maintenance:write',
  'documents:read',
  'documents:write',
  'alerts:read',
  'alerts:manage',
  'reports:read',
  'reports:export',
  'integrations:read',
  'integrations:manage',
  'audit:read',
  'ai:query',
];

const PRESENTATION_ROUTES = [
  '/',
  '/inbox',
  '/live-tracking',
  '/geofencing',
  '/vehicles',
  '/drivers',
  '/trips',
  '/routes',
  '/fuel',
  '/maintenance',
  '/alerts',
  '/reports',
  '/analytics',
  '/documents',
  '/imports',
  '/users',
  '/integrations',
  '/ai-assistant',
  '/settings',
];

function parseArgs(argv) {
  let screenshotPath = process.env.FLEETOS_SMOKE_SCREENSHOT
    ? path.resolve(process.env.FLEETOS_SMOKE_SCREENSHOT)
    : null;
  let localTiles = process.env.FLEETOS_SMOKE_LOCAL_TILES === 'true';
  let presentationAudit = process.env.FLEETOS_PRESENTATION_AUDIT === 'true';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--local-tiles') {
      localTiles = true;
    } else if (arg === '--presentation-audit') {
      presentationAudit = true;
    } else if (arg === '--screenshot' && argv[i + 1]) {
      screenshotPath = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { screenshotPath, localTiles, presentationAudit };
}

function createSolidPng(width, height, r, g, b) {
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i];
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate free TCP port.')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function resolveBrowserBinary() {
  if (process.env.FLEETOS_BROWSER_BIN && fs.existsSync(process.env.FLEETOS_BROWSER_BIN)) {
    return process.env.FLEETOS_BROWSER_BIN;
  }

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
            '/snap/bin/chromium',
          ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const locator = process.platform === 'win32' ? 'where' : 'which';
  const names =
    process.platform === 'win32'
      ? ['msedge', 'chrome']
      : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const name of names) {
    const res = spawnSync(locator, [name], { encoding: 'utf8' });
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim().split(/\r?\n/)[0];
    }
  }

  throw new Error(
    'No headless Chromium/Chrome/Edge browser executable found. Set FLEETOS_BROWSER_BIN to run the real-browser MapLibre smoke test.',
  );
}

const LIVE_VEHICLES = [
  {
    vehicleId: TEST_VEH_1,
    registrationNumber: 'MH12-REAL-1',
    vehicleName: 'Real Convoy Truck',
    vehicleType: 'HEAVY_TRUCK',
    assignedDriverName: 'Asha Patil',
    activeTrip: {
      id: 'trip-1',
      status: 'IN_PROGRESS',
      origin: 'JNPT Port',
      destination: 'Bhiwandi Hub',
    },
    lastUpdatedAt: '2026-12-07T10:10:00.000Z',
    connectionStatus: 'ONLINE',
    isSimulated: false,
    dataSource: 'WEBHOOK',
    telemetry: {
      vehicleId: TEST_VEH_1,
      deviceId: 'dev-1',
      deviceIdentifier: 'HW-001',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 54,
      heading: 45,
      ignitionOn: true,
      odometerKm: 12450,
      accuracyMeters: 4,
      recordedAt: '2026-12-07T10:10:00.000Z',
      dataSource: 'WEBHOOK',
      isSimulated: false,
      connectionStatus: 'ONLINE',
    },
  },
  {
    vehicleId: TEST_VEH_2,
    registrationNumber: 'MH12-REAL-2',
    vehicleName: 'Support Van',
    vehicleType: 'VAN',
    assignedDriverName: null,
    activeTrip: null,
    lastUpdatedAt: '2026-12-07T10:09:00.000Z',
    connectionStatus: 'STALE',
    isSimulated: false,
    dataSource: 'WEBHOOK',
    telemetry: {
      vehicleId: TEST_VEH_2,
      deviceId: 'dev-2',
      deviceIdentifier: 'HW-002',
      latitude: 19.086,
      longitude: 72.888,
      speedKmh: 18,
      heading: 180,
      ignitionOn: true,
      odometerKm: 8200,
      accuracyMeters: 6,
      recordedAt: '2026-12-07T10:09:00.000Z',
      dataSource: 'WEBHOOK',
      isSimulated: false,
      connectionStatus: 'STALE',
    },
  },
];

const GEOFENCES = [
  {
    id: 'gf-1',
    organizationId: TEST_ORG_ID,
    name: 'Mumbai Hub Poly',
    zoneType: 'DEPOT',
    shapeType: 'POLYGON',
    centerLat: null,
    centerLng: null,
    radiusMeters: null,
    polygonPoints: [
      { lat: 19.065, lng: 72.865 },
      { lat: 19.065, lng: 72.895 },
      { lat: 19.095, lng: 72.895 },
      { lat: 19.095, lng: 72.865 },
    ],
    isEnabled: true,
    assignedVehicleIds: [TEST_VEH_1],
    createdAt: '2026-12-07T00:00:00.000Z',
  },
];

const PLAYBACK = {
  vehicleId: TEST_VEH_1,
  nextCursor: null,
  summary: {
    pointCount: 3,
    distanceMeters: 2850,
    startedAt: '2026-12-07T09:50:00.000Z',
    endedAt: '2026-12-07T10:10:00.000Z',
    maxSpeedKmh: 58,
    containsSimulated: false,
  },
  points: [
    { ...LIVE_VEHICLES[0].telemetry, latitude: 19.062, longitude: 72.864, speedKmh: 38, recordedAt: '2026-12-07T09:50:00.000Z' },
    { ...LIVE_VEHICLES[0].telemetry, latitude: 19.07, longitude: 72.871, speedKmh: 58, recordedAt: '2026-12-07T10:00:00.000Z' },
    { ...LIVE_VEHICLES[0].telemetry },
  ],
};

const DASHBOARD_FIXTURE = {
  vehicles: { total: 2, active: 1, moving: 1, stopped: 0, maintenance: 0, inactive: 1 },
  trips: { inProgress: 1, plannedOrAssigned: 0, delayed: 0, completed: 4 },
  alerts: { open: 0, critical: 0 },
  drivers: { total: 2, available: 1 },
  fuelLast30Days: { totalLiters: 420, totalCost: 42000, containsEstimatedData: false },
  maintenanceLast30Days: { totalCost: 12000, upcomingSchedulesCount: 1 },
};

async function waitForHttpReady(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) {
          fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.ws.close();
  }
}

function fulfillJson(client, requestId, status, origin, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  return client.send('Fetch.fulfillRequest', {
    requestId,
    responseCode: status,
    responseHeaders: [
      { name: 'content-type', value: 'application/json' },
      { name: 'access-control-allow-origin', value: origin },
      { name: 'access-control-allow-credentials', value: 'true' },
    ],
    body,
  });
}

function parseCenter(centerText) {
  const [lngStr, latStr] = String(centerText ?? '').split(',');
  const lng = Number(lngStr);
  const lat = Number(latStr);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}

async function main() {
  const { screenshotPath, localTiles, presentationAudit } = parseArgs(process.argv.slice(2));

  const nextBuildIdPath = path.join(WEB_DIR, '.next', 'BUILD_ID');
  if (!fs.existsSync(nextBuildIdPath)) {
    throw new Error('Missing compiled apps/web/.next build. Run "npm run build --workspace @fleetos/web" first.');
  }

  const workerFile = path.join(WEB_DIR, 'public', 'maplibre', 'maplibre-gl-worker.mjs');
  if (!fs.existsSync(workerFile)) {
    throw new Error(`Missing MapLibre worker bundle at ${workerFile}. Run "npm run sync:maplibre-worker --workspace @fleetos/web".`);
  }

  const browserPath = resolveBrowserBinary();
  const nextPkgPath = require.resolve('next/package.json');
  const nextBin = path.join(path.dirname(nextPkgPath), 'dist', 'bin', 'next');

  const webPort = await getFreePort();
  const cdpPort = await getFreePort();
  const origin = `http://127.0.0.1:${webPort}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleetos-maplibre-smoke-'));
  const tilePngBase64 = localTiles ? createSolidPng(256, 256, 226, 232, 240).toString('base64') : null;

  const nextProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(webPort)], {
    cwd: WEB_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  nextProc.stderr.on('data', (d) => process.stderr.write(`[next] ${d}`));

  let browserProc = null;
  let cdp = null;

  try {
    await waitForHttpReady(`${origin}/login`, 20000);

    const browserArgs = [
      '--headless=new',
      '--window-size=1280,1000',
      '--enable-webgl',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      'about:blank',
    ];

    browserProc = spawn(browserPath, browserArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    browserProc.stderr.on('data', (d) => process.stderr.write(`[browser] ${d}`));

    await waitForHttpReady(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error(`No CDP page target found: ${JSON.stringify(targets)}`);
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const uncaughtErrors = [];
    const tileResponses = [];
    const tileLoadingFailures = [];
    const tileRequestIds = new Set();
    const nonTileErrors = [];
    let filteredSocketErrors = 0;

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const fetchPatterns = [{ urlPattern: 'http://localhost:4000/*' }];
    if (localTiles) {
      fetchPatterns.push({ urlPattern: 'https://tile.openstreetmap.org/*' });
    }
    await cdp.send('Fetch.enable', { patterns: fetchPatterns });

    cdp.on('Runtime.exceptionThrown', (params) => {
      uncaughtErrors.push(
        params.exceptionDetails?.exception?.description ??
          params.exceptionDetails?.text ??
          'Unknown Runtime Exception',
      );
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (!entry || entry.level !== 'error' || entry.url?.includes('favicon.ico')) return;
      if (entry.text?.includes('socket.io') || entry.text?.includes('localhost:4000')) {
        filteredSocketErrors += 1;
        return;
      }
      nonTileErrors.push(`[Log:${entry.source}] ${entry.text} (${entry.url ?? ''})`);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const msg = (params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (msg.includes('socket.io') || msg.includes('WebSocket connection to')) {
          filteredSocketErrors += 1;
          return;
        }
        nonTileErrors.push(msg);
      }
    });
    cdp.on('Network.requestWillBeSent', (params) => {
      const url = params.request?.url ?? '';
      if (url.includes('tile.openstreetmap.org')) {
        tileRequestIds.add(params.requestId);
      }
    });
    cdp.on('Network.loadingFailed', (params) => {
      if (tileRequestIds.has(params.requestId) && params.errorText !== 'net::ERR_ABORTED') {
        tileLoadingFailures.push({ requestId: params.requestId, errorText: params.errorText });
      }
    });
    cdp.on('Network.responseReceived', (params) => {
      const url = params.response?.url ?? '';
      if (url.includes('tile.openstreetmap.org')) {
        tileResponses.push({ url, status: params.response.status });
      }
    });

    cdp.on('Fetch.requestPaused', async (params) => {
      try {
        const url = params.request.url;
      if (url.includes('tile.openstreetmap.org') && tilePngBase64) {
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'content-type', value: 'image/png' },
            { name: 'access-control-allow-origin', value: '*' },
          ],
          body: tilePngBase64,
        });
        return;
      }

      if (params.request.method === 'OPTIONS') {
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 204,
          responseHeaders: [
            { name: 'access-control-allow-origin', value: origin },
            { name: 'access-control-allow-credentials', value: 'true' },
            { name: 'access-control-allow-methods', value: 'GET,POST,OPTIONS' },
            { name: 'access-control-allow-headers', value: 'authorization,content-type' },
          ],
          body: '',
        });
        return;
      }

      if (url.includes('/auth/refresh')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          status: 'AUTHENTICATED',
          accessToken: 'smoke-test-token',
        });
      } else if (url.includes('/auth/me')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          user: { id: 'u1', email: 'ops@fleetos.local', fullName: 'Smoke Admin', isPlatformSuperAdmin: false },
          activeOrganization: { id: TEST_ORG_ID, name: 'Smoke Org', slug: 'smoke', timezone: 'UTC', currency: 'INR', distanceUnit: 'KM' },
          role: 'ORG_OWNER',
          permissions: ALL_ORG_PERMISSIONS,
          memberships: [],
        });
      } else if (url.includes('/dashboard/summary')) {
        await fulfillJson(cdp, params.requestId, 200, origin, DASHBOARD_FIXTURE);
      } else if (url.includes('/dashboard/inbox')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          generatedAt: '2026-12-31T00:00:00.000Z',
          totals: {
            all: 0,
            unmappedGpsDevices: 0,
            vehiclesWithoutDriver: 0,
            vehiclesWithoutGps: 0,
            unassignedDrivers: 0,
            unassignedTrips: 0,
            incompleteProfiles: 0,
            regulatoryRisks: 0,
          },
          items: [],
        });
      } else if (url.includes('/demo-data/status')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          organizationId: TEST_ORG_ID,
          hasDemoData: false,
          hasProductionData: true,
          counts: {
            vehicles: 0,
            drivers: 0,
            routes: 0,
            trips: 0,
            gpsDevices: 0,
            telemetryEvents: 0,
            fuelRecords: 0,
            maintenanceRecords: 0,
            alerts: 0,
            total: 0,
          },
          notice: 'No synthetic demonstration records present in this organization.',
        });
      } else if (url.includes('/gps/live') || url.includes('/gps/spatial/viewport')) {
        await fulfillJson(cdp, params.requestId, 200, origin, LIVE_VEHICLES);
      } else if (url.includes('/geofences/events')) {
        await fulfillJson(cdp, params.requestId, 200, origin, []);
      } else if (url.includes('/geofences')) {
        await fulfillJson(cdp, params.requestId, 200, origin, GEOFENCES);
      } else if (url.includes('/playback')) {
        await fulfillJson(cdp, params.requestId, 200, origin, PLAYBACK);
      } else if (url.includes('/reports/')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          title: 'Fleet Utilization Report',
          generatedAt: '2026-12-07T00:00:00.000Z',
          columns: ['registrationNumber', 'vehicleName', 'distanceTravelledKm', 'tripCount'],
          rows: [],
          containsSimulatedData: false,
          containsEstimatedData: false,
        });
      } else if (url.includes('/organizations/onboarding')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          organization: { id: TEST_ORG_ID, name: 'Smoke Org', slug: 'smoke', timezone: 'UTC', currency: 'INR', distanceUnit: 'KM' },
          completedRequiredSteps: 6,
          totalRequiredSteps: 6,
          percentComplete: 100,
          isCompleted: true,
          completedAt: '2026-12-30T00:00:00.000Z',
          dismissedAt: null,
          steps: [],
        });
      } else if (url.includes('/organizations/entitlements')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          planTier: 'PRO',
          status: 'ACTIVE',
          usage: { vehicles: 2, users: 1 },
          limits: { maxVehicles: 50, maxUsers: 25, maxGpsDevices: 50, telemetryRetentionDays: 180 },
        });
      } else if (url.includes('/imports/specs')) {
        await fulfillJson(cdp, params.requestId, 200, origin, []);
      } else if (url.includes('/organizations/current') || url.includes('/settings')) {
        await fulfillJson(cdp, params.requestId, 200, origin, {
          id: TEST_ORG_ID,
          name: 'Smoke Org',
          slug: 'smoke',
          timezone: 'UTC',
          currency: 'INR',
          distanceUnit: 'KM',
        });
      } else {
        await fulfillJson(cdp, params.requestId, 200, origin, []);
      }
      } catch (err) {
        if (!String(err).includes('Invalid InterceptionId')) {
          throw err;
        }
      }
    });

    await cdp.send('Page.navigate', { url: `${origin}/live-tracking` });

    // Wait for MapLibre initialization, style load, WebGL context, GeoJSON layers, and vehicles
    let initialState = null;
    for (let i = 0; i < 45; i += 1) {
      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const container = document.querySelector('[data-testid="fleet-map-container"]');
          const canvas = document.querySelector('canvas.maplibregl-canvas');
          const zoomIn = document.querySelector('button.maplibregl-ctrl-zoom-in');
          const vItem = Array.from(document.querySelectorAll('li')).find(el => el.textContent?.includes('MH12-REAL-1'));
          const gl = canvas ? (canvas.getContext('webgl2') || canvas.getContext('webgl')) : null;
          return {
            loaded: container?.dataset?.mapLoaded === 'true',
            sourcesLoaded: (container?.dataset?.sourcesLoaded ?? '').split(',').filter(Boolean),
            layersLoaded: (container?.dataset?.layersLoaded ?? '').split(',').filter(Boolean),
            vehicleCount: container?.dataset?.vehicleCount ?? '0',
            geofenceCount: container?.dataset?.geofenceCount ?? '0',
            hasCanvas: !!canvas,
            canvasRect: canvas ? canvas.getBoundingClientRect().toJSON() : null,
            webgl: gl ? {
              ok: !gl.isContextLost(),
              version: String(gl.getParameter(gl.VERSION) ?? ''),
              renderer: String(gl.getParameter(gl.RENDERER) ?? ''),
            } : { ok: false, version: '', renderer: '' },
            hasZoomIn: !!zoomIn,
            hasVehicleListItem: !!vItem,
          };
        })()`,
        returnByValue: true,
      });
      initialState = evalRes.result?.value;
      if (
        initialState?.loaded &&
        initialState?.hasCanvas &&
        initialState?.webgl?.ok &&
        initialState?.hasZoomIn &&
        initialState?.hasVehicleListItem &&
        initialState.sourcesLoaded.includes('fleetos-vehicles') &&
        initialState.sourcesLoaded.includes('fleetos-geofences') &&
        initialState.sourcesLoaded.includes('fleetos-route')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (!initialState?.loaded || !initialState?.hasCanvas || !initialState?.webgl?.ok) {
      throw new Error(`MapLibre initialization/WebGL/style check failed: ${JSON.stringify(initialState)}`);
    }

    const workerCheck = await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        const res = await fetch('/maplibre/maplibre-gl-worker.mjs');
        const text = await res.text();
        return { status: res.status, contentType: res.headers.get('content-type'), bytes: text.length };
      })()`,
      returnByValue: true,
    });

    // Select MH12-REAL-1 -> triggers GeoJSON popup + route geometry visualization
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const li = Array.from(document.querySelectorAll('li')).find(el => el.textContent?.includes('MH12-REAL-1'));
        const btn = li?.querySelector('button') ?? li;
        btn?.click();
      })()`,
    });
    await new Promise((r) => setTimeout(r, 2000));

    const beforeNav = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const c = document.querySelector('[data-testid="fleet-map-container"]');
        return {
          scale: document.querySelector('.maplibregl-ctrl-scale')?.textContent ?? '',
          mapCenter: c?.dataset?.mapCenter ?? '',
          mapZoom: Number(c?.dataset?.mapZoom ?? '0'),
          mapResizeCount: Number(c?.dataset?.mapResizeCount ?? '0'),
          routePointCount: c?.dataset?.routePointCount ?? '0',
          popupText: document.querySelector('.maplibregl-popup-content')?.textContent ?? '',
          hasPlaybackBanner: document.body.innerText.includes('2.85 km'),
          tileWarning: document.body.innerText.includes('Map tile or style resource failed') || document.body.innerText.includes('Worker failed'),
        };
      })()`,
      returnByValue: true,
    });

    // Zoom in twice and wait for zoom settle
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('button.maplibregl-ctrl-zoom-in')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 600));
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('button.maplibregl-ctrl-zoom-in')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 900));

    const afterZoom = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const c = document.querySelector('[data-testid="fleet-map-container"]');
        return {
          scale: document.querySelector('.maplibregl-ctrl-scale')?.textContent ?? '',
          mapZoom: Number(c?.dataset?.mapZoom ?? '0'),
          mapCenter: c?.dataset?.mapCenter ?? '',
        };
      })()`,
      returnByValue: true,
    });

    // Drag pan canvas smoothly on empty top-left corner and verify geographic center shifts
    const cx = Math.round(initialState.canvasRect.left + 80);
    const cy = Math.round(initialState.canvasRect.top + 80);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    for (let s = 1; s <= 6; s += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: cx + s * 20,
        y: cy + s * 12,
        button: 'left',
      });
      await new Promise((r) => setTimeout(r, 30));
    }
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: cx + 120,
      y: cy + 72,
      button: 'left',
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 1400));

    const afterPan = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const c = document.querySelector('[data-testid="fleet-map-container"]');
        return {
          scale: document.querySelector('.maplibregl-ctrl-scale')?.textContent ?? '',
          mapCenter: c?.dataset?.mapCenter ?? '',
          mapZoom: Number(c?.dataset?.mapZoom ?? '0'),
          attrib: document.querySelector('.maplibregl-ctrl-attrib')?.textContent ?? '',
          tileWarning: document.body.innerText.includes('Map tile or style resource failed') || document.body.innerText.includes('Map initialization failed'),
        };
      })()`,
      returnByValue: true,
    });

    if (screenshotPath) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
    }

    // Resize viewport -> verify canvas dims + ResizeObserver map.resize() callback count increase
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 820,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 600));
    const afterResize = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const c = document.querySelector('[data-testid="fleet-map-container"]');
        const canvas = document.querySelector('canvas.maplibregl-canvas');
        return {
          width: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
          mapResizeCount: Number(c?.dataset?.mapResizeCount ?? '0'),
        };
      })()`,
      returnByValue: true,
    });

    // Navigate away via client link -> verify MapLibre resource unmount cleanup
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('a[href="/alerts"]')?.click()`,
    });
    let cleanupCheck = null;
    for (let i = 0; i < 20; i += 1) {
      const res = await cdp.send('Runtime.evaluate', {
        expression: `(() => ({
          pathname: window.location.pathname,
          hasMapCanvas: !!document.querySelector('canvas.maplibregl-canvas'),
        }))()`,
        returnByValue: true,
      });
      cleanupCheck = res.result?.value;
      if (cleanupCheck?.pathname === '/alerts' && !cleanupCheck?.hasMapCanvas) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    // Optional presentation readiness audit across all 17 routes & desktop/mobile viewports
    const presentationResults = [];
    if (presentationAudit) {
      for (const vp of [
        { name: 'desktop', width: 1280, height: 900, mobile: false },
        { name: 'mobile', width: 390, height: 844, mobile: true },
      ]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: vp.mobile,
        });
        const routesToVisit = vp.name === 'desktop' ? PRESENTATION_ROUTES : ['/', '/live-tracking', '/geofencing', '/vehicles'];
        for (const route of routesToVisit) {
          await cdp.send('Page.navigate', { url: `${origin}${route}` });
          let routeVal = null;
          for (let attempt = 0; attempt < 15; attempt += 1) {
            await new Promise((r) => setTimeout(r, 250));
            const routeRes = await cdp.send('Runtime.evaluate', {
              expression: `(() => ({
                path: window.location.pathname,
                hasHeading: !!document.querySelector('h1'),
                heading: document.querySelector('h1')?.textContent?.trim() ?? '',
                overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
                hasMobileDrawerTrigger: !!document.querySelector('button[aria-label="Open navigation menu"]'),
              }))()`,
              returnByValue: true,
            });
            routeVal = routeRes.result?.value;
            if (routeVal?.hasHeading && routeVal.path === route) {
              break;
            }
          }
          presentationResults.push({ viewport: vp.name, ...routeVal });
        }
      }
    }

    const tileOkCount = tileResponses.filter((t) => t.status >= 200 && t.status < 300).length;
    const tileFailedCount =
      tileResponses.filter((t) => t.status >= 400).length + tileLoadingFailures.length;
    const beforeCenterObj = parseCenter(beforeNav.result?.value?.mapCenter);
    const afterPanCenterObj = parseCenter(afterPan.result?.value?.mapCenter);
    const centerMovedDelta =
      beforeCenterObj && afterPanCenterObj
        ? Math.hypot(afterPanCenterObj.lng - beforeCenterObj.lng, afterPanCenterObj.lat - beforeCenterObj.lat)
        : 0;

    const summary = {
      browserPath,
      origin,
      tileMode: localTiles ? 'fixture-local-png' : 'external-osm',
      webgl: initialState.webgl,
      canvas: initialState.canvasRect,
      sourcesLoaded: initialState.sourcesLoaded,
      layersLoaded: initialState.layersLoaded,
      vehicleCount: Number(initialState.vehicleCount),
      geofenceCount: Number(initialState.geofenceCount),
      routePointCount: Number(beforeNav.result?.value?.routePointCount ?? '0'),
      workerCheck: workerCheck.result?.value,
      beforeNav: beforeNav.result?.value,
      afterZoom: afterZoom.result?.value,
      afterPan: afterPan.result?.value,
      centerMovedDelta,
      afterResize: {
        ...afterResize.result?.value,
        initialWidth: Math.round(initialState.canvasRect.width),
      },
      cleanupCheck,
      tileResponsesCount: tileResponses.length,
      tileOkCount,
      tileFailedCount,
      filteredSocketErrors,
      uncaughtErrors,
      nonTileConsoleErrors: nonTileErrors,
      ...(presentationAudit ? { presentationResults } : {}),
      ...(screenshotPath ? { screenshotPath } : {}),
    };
    console.log(JSON.stringify(summary, null, 2));

    if (nonTileErrors.length > 0 || uncaughtErrors.length > 0) {
      throw new Error(`Console/runtime errors detected: ${JSON.stringify({ uncaughtErrors, nonTileErrors })}`);
    }
    if (!localTiles && tileFailedCount > 0) {
      throw new Error(`External tile request failures detected (${tileFailedCount}): ${JSON.stringify({ tileResponses: tileResponses.filter((t) => t.status >= 400), tileLoadingFailures })}`);
    }
    if (tileOkCount === 0) {
      throw new Error('Expected at least 1 HTTP 200 raster map tile response.');
    }
    if (workerCheck.result?.value?.status !== 200 || (workerCheck.result?.value?.bytes ?? 0) < 100000) {
      throw new Error(`MapLibre worker check failed: ${JSON.stringify(workerCheck.result?.value)}`);
    }
    if (!initialState.layersLoaded.includes('fleetos-vehicle-points') || !initialState.layersLoaded.includes('fleetos-geofences-fill') || !initialState.layersLoaded.includes('fleetos-route-line')) {
      throw new Error(`Expected rendered GeoJSON layers missing: ${JSON.stringify(initialState.layersLoaded)}`);
    }
    if (!beforeNav.result?.value?.popupText?.includes('MH12-REAL-1') || !beforeNav.result?.value?.popupText?.includes('Asha Patil')) {
      throw new Error(`Expected MapLibre popup with MH12-REAL-1 & Asha Patil, got: ${JSON.stringify(beforeNav.result?.value)}`);
    }
    if (!beforeNav.result?.value?.hasPlaybackBanner || Number(beforeNav.result?.value?.routePointCount) !== 3) {
      throw new Error(`Expected route geometry and playback summary (2.85 km), got: ${JSON.stringify(beforeNav.result?.value)}`);
    }
    if (!(afterZoom.result?.value?.mapZoom > beforeNav.result?.value?.mapZoom) || afterZoom.result?.value?.scale === beforeNav.result?.value?.scale) {
      throw new Error(`Expected zoom level & scale progression, got: ${JSON.stringify({ before: beforeNav.result?.value, afterZoom: afterZoom.result?.value })}`);
    }
    if (centerMovedDelta <= 0.0005) {
      throw new Error(`Expected geographic map center change after drag pan, got delta=${centerMovedDelta}`);
    }
    if (
      afterResize.result?.value?.width === Math.round(initialState.canvasRect.width) ||
      !(afterResize.result?.value?.mapResizeCount > beforeNav.result?.value?.mapResizeCount)
    ) {
      throw new Error(`Expected map container resize & ResizeObserver callback, got: ${JSON.stringify(afterResize.result?.value)}`);
    }
    if (!cleanupCheck?.pathname?.includes('/alerts') || cleanupCheck?.hasMapCanvas) {
      throw new Error(`Expected MapLibre canvas cleanup on navigation away, got: ${JSON.stringify(cleanupCheck)}`);
    }
    if (afterPan.result?.value?.tileWarning) {
      throw new Error(`MapLibre warning banner present: ${JSON.stringify(afterPan.result?.value)}`);
    }
    if (presentationAudit) {
      const broken = presentationResults.filter((r) => !r.hasHeading || r.overflowPx > 2);
      if (broken.length > 0) {
        throw new Error(`Presentation responsiveness/route audit found issues: ${JSON.stringify(broken)}`);
      }
    }
  } finally {
    try { cdp?.close(); } catch {}
    try { browserProc?.kill('SIGKILL'); } catch {}
    try { nextProc.kill('SIGKILL'); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
