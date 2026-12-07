import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const maplibrePkgPath = require.resolve('maplibre-gl/package.json');
const workerSourcePath = path.join(path.dirname(maplibrePkgPath), 'dist', 'maplibre-gl-worker.mjs');

if (!fs.existsSync(workerSourcePath)) {
  throw new Error(`MapLibre worker bundle not found at ${workerSourcePath}`);
}

const targetDir = path.join(webRoot, 'public', 'maplibre');
const targetPath = path.join(targetDir, 'maplibre-gl-worker.mjs');

fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(workerSourcePath, targetPath);
