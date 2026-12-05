'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  GeofenceShapeType,
  GeofenceZoneType,
  PermissionCode,
  type GeofenceEventView,
  type GeofenceView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function GeofencingPage() {
  const { apiCall, hasPermission } = useAuth();
  const [geofences, setGeofences] = useState<GeofenceView[]>([]);
  const [events, setEvents] = useState<GeofenceEventView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [zoneType, setZoneType] = useState<GeofenceZoneType>(GeofenceZoneType.DEPOT);
  const [centerLat, setCenterLat] = useState('19.0760');
  const [centerLng, setCenterLng] = useState('72.8777');
  const [radiusMeters, setRadiusMeters] = useState('500');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [g, e] = await Promise.all([
        apiCall<GeofenceView[]>('/geofences'),
        apiCall<GeofenceEventView[]>('/geofences/events'),
      ]);
      setGeofences(g);
      setEvents(e);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load geofences.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/geofences', {
        method: 'POST',
        body: {
          name,
          zoneType,
          shapeType: GeofenceShapeType.CIRCLE,
          centerLat: Number(centerLat),
          centerLng: Number(centerLng),
          radiusMeters: Number(radiusMeters),
        },
      });
      setName('');
      setNotice('Circular geofence created.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create geofence.');
    }
  };

  if (loading) return <LoadingState label="Loading geofences..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Geofencing"
        description="Define geographical zones and inspect anti-flap entry/exit events."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {hasPermission(PermissionCode.GEOFENCES_WRITE) ? (
        <Panel title="Create Circular Geofence">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-5">
            <input
              required
              placeholder="Zone Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={zoneType}
              onChange={(e) => setZoneType(e.target.value as GeofenceZoneType)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {Object.values(GeofenceZoneType).map((zt) => (
                <option key={zt} value={zt}>
                  {zt}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              required
              value={centerLat}
              onChange={(e) => setCenterLat(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="Latitude"
            />
            <input
              type="number"
              step="any"
              required
              value={centerLng}
              onChange={(e) => setCenterLng(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="Longitude"
            />
            <div className="flex gap-2">
              <input
                type="number"
                required
                min={10}
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(e.target.value)}
                className="w-24 rounded-lg border border-slate-300 px-2 py-2 text-sm"
                placeholder="Meters"
              />
              <Button type="submit">Create</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title={`Active Zones (${geofences.length})`}>
          {geofences.length === 0 ? (
            <EmptyState title="No geofences yet" description="Create a zone above to monitor vehicle boundaries." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {geofences.map((gf) => (
                <li key={gf.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-semibold text-slate-900">{gf.name}</p>
                    <p className="text-xs text-slate-500">
                      {gf.shapeType} · {gf.zoneType} · {gf.radiusMeters ?? 'Polygon'} m
                    </p>
                  </div>
                  <StatusBadge label={gf.isEnabled ? 'ACTIVE' : 'INACTIVE'} />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`Recent Entry/Exit Events (${events.length})`}>
          {events.length === 0 ? (
            <EmptyState title="No geofence events" description="Entry/exit transitions appear once vehicles cross assigned zones." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {events.map((ev) => (
                <li key={ev.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{ev.geofenceName}</p>
                    <p className="text-xs text-slate-500">
                      {new Date(ev.occurredAt).toLocaleString()}
                    </p>
                  </div>
                  <StatusBadge label={ev.eventType} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
