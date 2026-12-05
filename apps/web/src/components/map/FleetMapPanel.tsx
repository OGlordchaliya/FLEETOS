'use client';

import React, { useMemo } from 'react';
import { getMapProviderCapabilities, type MapProviderType } from '@fleetos/map-core';
import {
  DeviceConnectionStatus,
  type GeofenceView,
  type LiveVehicleTrackingView,
} from '@fleetos/shared-types';
import { MapPin, Radio } from 'lucide-react';
import { StatusBadge } from '../ui/DesignSystem';

export function FleetMapPanel({
  vehicles,
  geofences = [],
  selectedVehicleId,
  onSelectVehicle,
}: {
  vehicles: LiveVehicleTrackingView[];
  geofences?: GeofenceView[];
  selectedVehicleId?: string | null;
  onSelectVehicle?: (vehicleId: string) => void;
}) {
  const provider =
    (process.env.NEXT_PUBLIC_MAP_PROVIDER as MapProviderType | undefined) ?? 'maplibre_osm';
  const capabilities = useMemo(() => getMapProviderCapabilities(provider), [provider]);

  const located = useMemo(
    () => vehicles.filter((v) => v.telemetry !== null),
    [vehicles],
  );
  const containsSimulated = located.some((v) => v.isSimulated);

  const bounds = useMemo(() => {
    if (located.length === 0) {
      return { minLat: 18.8, maxLat: 19.3, minLng: 72.7, maxLng: 73.1 };
    }
    const lats = located.map((v) => v.telemetry!.latitude);
    const lngs = located.map((v) => v.telemetry!.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const padLat = Math.max(0.02, (maxLat - minLat) * 0.25);
    const padLng = Math.max(0.02, (maxLng - minLng) * 0.25);
    return {
      minLat: minLat - padLat,
      maxLat: maxLat + padLat,
      minLng: minLng - padLng,
      maxLng: maxLng + padLng,
    };
  }, [located]);

  const projectPoint = (lat: number, lng: number) => {
    const x = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng || 1)) * 760 + 20;
    const y = (1 - (lat - bounds.minLat) / (bounds.maxLat - bounds.minLat || 1)) * 340 + 20;
    return { x, y };
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Radio className="h-4 w-4 text-sky-600" />
          <span>Map Abstraction: {capabilities.provider}</span>
          <span className="text-slate-400">|</span>
          <span className="font-normal text-slate-500">
            Located vehicles: {located.length} / {vehicles.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {containsSimulated ? (
            <StatusBadge label="SIMULATED TELEMETRY PRESENT" tone="warning" />
          ) : null}
          {!capabilities.supportsLiveTrafficOverlay ? (
            <StatusBadge label="Static Tile Mode" tone="neutral" />
          ) : null}
        </div>
      </div>

      <div className="relative bg-slate-900">
        <svg viewBox="0 0 800 380" className="h-72 w-full sm:h-88">
          <defs>
            <pattern id="fleetGrid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path
                d="M 40 0 L 0 0 0 40"
                fill="none"
                stroke="rgba(148, 163, 184, 0.12)"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect width="800" height="380" fill="url(#fleetGrid)" />

          {geofences.map((gf) => {
            if (gf.centerLat !== null && gf.centerLng !== null) {
              const p = projectPoint(gf.centerLat, gf.centerLng);
              return (
                <g key={gf.id}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={28}
                    fill="rgba(14, 165, 233, 0.14)"
                    stroke="#38bdf8"
                    strokeDasharray="4 3"
                    strokeWidth="1.5"
                  />
                  <text x={p.x} y={p.y - 34} textAnchor="middle" fill="#7dd3fc" fontSize="10">
                    {gf.name}
                  </text>
                </g>
              );
            }
            return null;
          })}

          {located.map((v) => {
            const t = v.telemetry!;
            const p = projectPoint(t.latitude, t.longitude);
            const selected = v.vehicleId === selectedVehicleId;
            const fill =
              v.connectionStatus === DeviceConnectionStatus.ONLINE
                ? v.isSimulated
                  ? '#f59e0b'
                  : '#10b981'
                : v.connectionStatus === DeviceConnectionStatus.STALE
                  ? '#fb923c'
                  : '#ef4444';

            return (
              <g
                key={v.vehicleId}
                className="cursor-pointer"
                onClick={() => onSelectVehicle?.(v.vehicleId)}
              >
                {selected ? (
                  <circle cx={p.x} cy={p.y} r="16" fill="rgba(56, 189, 248, 0.3)" />
                ) : null}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="7"
                  fill={fill}
                  stroke="#ffffff"
                  strokeWidth="2"
                />
                <text
                  x={p.x}
                  y={p.y + 19}
                  textAnchor="middle"
                  fill="#f8fafc"
                  fontSize="10"
                  fontWeight="600"
                >
                  {v.registrationNumber}
                </text>
              </g>
            );
          })}
        </svg>

        {located.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center text-slate-300">
            <MapPin className="h-7 w-7 text-slate-400" />
            <p className="mt-2 text-sm font-medium">No telemetry coordinates received yet</p>
            <p className="mt-0.5 text-xs text-slate-400">
              Pair a GPS device or run a development simulator tick under Integrations.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
