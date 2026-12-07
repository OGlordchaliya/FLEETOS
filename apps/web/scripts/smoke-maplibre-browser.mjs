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

function parseArgs(argv) {
  let screenshotPath = process.env.FLEETOS_SMOKE_SCREENSHOT
    ? path.resolve(process.env.FLEETOS_SMOKE_SCREENSHOT)
    : null;
  let localTiles = process.env.FLEETOS_SMOKE_LOCAL_TILES === 'true';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--local-tiles') {
      localTiles = true;
    } else if (arg === '--screenshot' && argv[i + 1]) {
      screenshotPath = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { screenshotPath, localTiles };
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type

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

async function main() {
  const { screenshotPath, localTiles } = parseArgs(process.argv.slice(2));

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
    const nonTileErrors = [];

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
      uncaughtErrors.push(params.exceptionDetails?.text ?? 'Unknown Runtime Exception');
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (
        entry &&
        entry.level === 'error' &&
        !entry.text?.includes('socket.io') &&
        !entry.text?.includes('4000') &&
        !entry.url?.includes('favicon.ico')
      ) {
        nonTileErrors.push(`[Log:${entry.source}] ${entry.text} (${entry.url ?? ''})`);
      }
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const msg = (params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (!msg.includes('socket.io') && !msg.includes('WebSocket')) {
          nonTileErrors.push(msg);
        }
      }
    });
    cdp.on('Network.responseReceived', (params) => {
      const url = params.response?.url ?? '';
      if (url.includes('tile.openstreetmap.org')) {
        tileResponses.push({ url, status: params.response.status });
      }
    });
    cdp.on('Fetch.requestPaused', async (params) => {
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
          permissions: ['telemetry:read', 'geofences:read'],
          memberships: [],
        });
      } else if (url.includes('/gps/live') || url.includes('/gps/spatial/viewport')) {
        await fulfillJson(cdp, params.requestId, 200, origin, LIVE_VEHICLES);
      } else if (url.includes('/geofences')) {
        await fulfillJson(cdp, params.requestId, 200, origin, GEOFENCES);
      } else if (url.includes('/playback')) {
        await fulfillJson(cdp, params.requestId, 200, origin, PLAYBACK);
      } else {
        await fulfillJson(cdp, params.requestId, 200, origin, {});
      }
    });

    await cdp.send('Page.navigate', { url: `${origin}/live-tracking` });

    let state = null;
    for (let i = 0; i < 40; i += 1) {
      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const canvas = document.querySelector('canvas.maplibregl-canvas');
          const zoomIn = document.querySelector('button.maplibregl-ctrl-zoom-in');
          const vItem = Array.from(document.querySelectorAll('li')).find(el => el.textContent?.includes('MH12-REAL-1'));
          return {
            hasCanvas: !!canvas,
            canvasRect: canvas ? canvas.getBoundingClientRect().toJSON() : null,
            hasZoomIn: !!zoomIn,
            hasVehicleListItem: !!vItem,
          };
        })()`,
        returnByValue: true,
      });
      state = evalRes.result?.value;
      if (state?.hasCanvas && state?.hasZoomIn && state?.hasVehicleListItem && state.canvasRect.width > 100) {
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (!state?.hasCanvas || state.canvasRect.width <= 100 || state.canvasRect.height <= 100) {
      throw new Error(`MapLibre canvas did not initialize properly: ${JSON.stringify(state)}`);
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

    // Wait briefly for initial tiles + MapLibre 'load' event
    await new Promise((r) => setTimeout(r, 3000));

    // Select MH12-REAL-1 -> triggers GeoJSON popup & route playback
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const li = Array.from(document.querySelectorAll('li')).find(el => el.textContent?.includes('MH12-REAL-1'));
        const btn = li?.querySelector('button') ?? li;
        btn?.click();
      })()`,
    });
    await new Promise((r) => setTimeout(r, 2000));

    const beforeNav = await cdp.send('Runtime.evaluate', {
      expression: `(() => ({
        scale: document.querySelector('.maplibregl-ctrl-scale')?.textContent ?? '',
        popupText: document.querySelector('.maplibregl-popup-content')?.textContent ?? '',
        hasPlaybackBanner: document.body.innerText.includes('2.85 km'),
        tileWarning: document.body.innerText.includes('Map tile or style resource failed') || document.body.innerText.includes('Worker failed'),
      }))()`,
      returnByValue: true,
    });

    // Click zoom-in twice + drag pan across top-left canvas
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('button.maplibregl-ctrl-zoom-in')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 600));
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('button.maplibregl-ctrl-zoom-in')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 600));

    const cx = Math.round(state.canvasRect.left + 80);
    const cy = Math.round(state.canvasRect.top + 80);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + 90, y: cy + 40, button: 'left' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + 90, y: cy + 40, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 1500));

    const afterNav = await cdp.send('Runtime.evaluate', {
      expression: `(() => ({
        scale: document.querySelector('.maplibregl-ctrl-scale')?.textContent ?? '',
        tileWarning: document.body.innerText.includes('Map tile or style resource failed') || document.body.innerText.includes('Map initialization failed'),
        attrib: document.querySelector('.maplibregl-ctrl-attrib')?.textContent ?? '',
      }))()`,
      returnByValue: true,
    });

    if (screenshotPath) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
    }

    const tileOkCount = tileResponses.filter((t) => t.status === 200).length;
    const summary = {
      browserPath,
      origin,
      localTiles,
      canvas: state.canvasRect,
      workerCheck: workerCheck.result?.value,
      beforeNav: beforeNav.result?.value,
      afterNav: afterNav.result?.value,
      tileResponsesCount: tileResponses.length,
      tileOkCount,
      uncaughtErrors,
      nonTileConsoleErrors: nonTileErrors,
      ...(screenshotPath ? { screenshotPath } : {}),
    };
    console.log(JSON.stringify(summary, null, 2));

    if (nonTileErrors.length > 0 || uncaughtErrors.length > 0) {
      throw new Error(`Console/runtime errors detected: ${JSON.stringify({ uncaughtErrors, nonTileErrors })}`);
    }
    if (workerCheck.result?.value?.status !== 200 || (workerCheck.result?.value?.bytes ?? 0) < 100000) {
      throw new Error(`MapLibre worker check failed: ${JSON.stringify(workerCheck.result?.value)}`);
    }
    if (tileOkCount === 0) {
      throw new Error('Expected at least 1 HTTP 200 raster map tile response.');
    }
    if (!beforeNav.result?.value?.popupText?.includes('MH12-REAL-1') || !beforeNav.result?.value?.popupText?.includes('Asha Patil')) {
      throw new Error(`Expected MapLibre popup with MH12-REAL-1 & Asha Patil, got: ${JSON.stringify(beforeNav.result?.value)}`);
    }
    if (!beforeNav.result?.value?.hasPlaybackBanner) {
      throw new Error(`Expected route playback summary (2.85 km), got: ${JSON.stringify(beforeNav.result?.value)}`);
    }
    if (afterNav.result?.value?.scale === beforeNav.result?.value?.scale) {
      throw new Error(`Expected scale change after zoom controls, got: ${JSON.stringify({ before: beforeNav.result?.value?.scale, after: afterNav.result?.value?.scale })}`);
    }
    if (afterNav.result?.value?.tileWarning) {
      throw new Error(`MapLibre warning banner present: ${JSON.stringify(afterNav.result?.value)}`);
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
