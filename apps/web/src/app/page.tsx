import { Activity, ShieldCheck, Truck } from 'lucide-react';
import { getMapProviderCapabilities } from '@fleetos/map-core';

async function fetchApiHealth() {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';
  try {
    const res = await fetch(`${apiUrl}/health`, { cache: 'no-store' });
    if (!res.ok) return { reachable: false, status: `HTTP ${res.status}` };
    const data = (await res.json()) as { status: string; service: string; version: string };
    return { reachable: true, status: `${data.service} v${data.version} (${data.status})` };
  } catch {
    return { reachable: false, status: 'API server not running' };
  }
}

export default async function HomePage() {
  const apiHealth = await fetchApiHealth();
  const mapCapabilities = getMapProviderCapabilities('maplibre_osm');

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center px-6 py-16">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-3 text-sky-700">
          <Truck className="h-7 w-7" />
          <span className="text-sm font-semibold tracking-wider uppercase">
            FleetOS Platform Foundation
          </span>
        </div>

        <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900">
          FleetOS — Commercial Fleet Management SaaS
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Phase 1 baseline workspace is active. Next phase builds the full 17-section enterprise
          UI design system, followed by multi-tenant PostgreSQL/PostGIS APIs and GPS telemetry.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <Activity className="h-4 w-4 text-sky-600" />
              Backend API Health
            </div>
            <p className="mt-2 text-sm font-semibold text-slate-900">{apiHealth.status}</p>
            <p className="mt-1 text-xs text-slate-500">
              {apiHealth.reachable ? 'Connected to NestJS /api/v1/health' : 'Start @fleetos/api to connect'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Map Abstraction Ready
            </div>
            <p className="mt-2 text-sm font-semibold text-slate-900">{mapCapabilities.provider}</p>
            <p className="mt-1 text-xs text-slate-500">
              Vector tiles: {mapCapabilities.supportsVectorTiles ? 'Supported' : 'No'} | Decoupled
              from GPS telemetry
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
