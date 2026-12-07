'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  GeofenceShapeType,
  GeofenceZoneType,
  PermissionCode,
  type GeofenceEventView,
  type GeofencePoint,
  type GeofenceSpatialVehiclesView,
  type GeofenceView,
  type LiveVehicleTrackingView,
} from '@fleetos/shared-types';
import { FleetMapPanel } from '@/components/map/FleetMapPanel';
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

function parsePolygonInput(raw: string): GeofencePoint[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return lines.map((line) => {
    const [latStr, lngStr] = line.split(',').map((s) => s.trim());
    const lat = Number(latStr);
    const lng = Number(lngStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error(`Invalid coordinate pair "${line}". Expected "lat, lng".`);
    }
    return { lat, lng };
  });
}

function formatPolygonInput(points: GeofencePoint[] | null): string {
  if (!points || points.length === 0) {
    return '19.0600, 72.8600\n19.0600, 72.9000\n19.0950, 72.9000\n19.0950, 72.8600';
  }
  return points.map((p) => `${p.lat}, ${p.lng}`).join('\n');
}

export default function GeofencingPage() {
  const { apiCall, hasPermission } = useAuth();
  const [geofences, setGeofences] = useState<GeofenceView[]>([]);
  const [events, setEvents] = useState<GeofenceEventView[]>([]);
  const [liveVehicles, setLiveVehicles] = useState<LiveVehicleTrackingView[]>([]);
  const [spatialInspection, setSpatialInspection] = useState<GeofenceSpatialVehiclesView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [zoneType, setZoneType] = useState<GeofenceZoneType>(GeofenceZoneType.DEPOT);
  const [shapeType, setShapeType] = useState<GeofenceShapeType>(GeofenceShapeType.CIRCLE);
  const [centerLat, setCenterLat] = useState('19.0760');
  const [centerLng, setCenterLng] = useState('72.8777');
  const [radiusMeters, setRadiusMeters] = useState('500');
  const [polygonText, setPolygonText] = useState(
    '19.0600, 72.8600\n19.0600, 72.9000\n19.0950, 72.9000\n19.0950, 72.8600',
  );
  const [assignVehicleId, setAssignVehicleId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [g, e, v] = await Promise.all([
        apiCall<GeofenceView[]>('/geofences'),
        apiCall<GeofenceEventView[]>('/geofences/events'),
        apiCall<LiveVehicleTrackingView[]>('/gps/live').catch(() => []),
      ]);
      setGeofences(g);
      setEvents(e);
      setLiveVehicles(v);
      if (!assignVehicleId && v.length > 0) {
        setAssignVehicleId(v[0]!.vehicleId);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load geofences.');
    } finally {
      setLoading(false);
    }
  }, [apiCall, assignVehicleId]);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setZoneType(GeofenceZoneType.DEPOT);
    setShapeType(GeofenceShapeType.CIRCLE);
    setCenterLat('19.0760');
    setCenterLng('72.8777');
    setRadiusMeters('500');
    setPolygonText(formatPolygonInput(null));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const payload =
        shapeType === GeofenceShapeType.CIRCLE
          ? {
              name,
              zoneType,
              shapeType,
              centerLat: Number(centerLat),
              centerLng: Number(centerLng),
              radiusMeters: Number(radiusMeters),
            }
          : {
              name,
              zoneType,
              shapeType,
              polygonPoints: parsePolygonInput(polygonText),
            };

      if (editingId) {
        await apiCall(`/geofences/${editingId}`, {
          method: 'PATCH',
          body: payload,
        });
        setNotice('Geofence updated.');
      } else {
        await apiCall('/geofences', {
          method: 'POST',
          body: payload,
        });
        setNotice(`${shapeType} geofence created.`);
      }
      resetForm();
      await load();
    } catch (err) {
      setError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : 'Unable to save geofence.',
      );
    }
  };

  const handleEditSelect = (gf: GeofenceView) => {
    setEditingId(gf.id);
    setName(gf.name);
    setZoneType(gf.zoneType);
    setShapeType(gf.shapeType);
    setCenterLat(gf.centerLat !== null ? String(gf.centerLat) : '19.0760');
    setCenterLng(gf.centerLng !== null ? String(gf.centerLng) : '72.8777');
    setRadiusMeters(gf.radiusMeters !== null ? String(gf.radiusMeters) : '500');
    setPolygonText(formatPolygonInput(gf.polygonPoints));
  };

  const handleToggleEnabled = async (gf: GeofenceView) => {
    try {
      await apiCall(`/geofences/${gf.id}`, {
        method: 'PATCH',
        body: { isEnabled: !gf.isEnabled },
      });
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to toggle geofence.');
    }
  };

  const handleAssignVehicle = async (geofenceId: string) => {
    if (!assignVehicleId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiCall<{ assignedCount: number }>(`/geofences/${geofenceId}/vehicles`, {
        method: 'POST',
        body: { vehicleIds: [assignVehicleId] },
      });
      setNotice(`Assigned ${res.assignedCount} vehicle(s) to geofence.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to assign vehicle.');
    }
  };

  const handleInspectSpatial = async (geofenceId: string) => {
    try {
      const result = await apiCall<GeofenceSpatialVehiclesView>(
        `/gps/spatial/geofences/${geofenceId}/vehicles`,
      );
      setSpatialInspection(result);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to evaluate PostGIS containment.');
    }
  };

  if (loading) return <LoadingState label="Loading geofences..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Geofencing"
        description="Define circular or polygon zones stored in PostGIS and inspect anti-flap entry/exit events."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <FleetMapPanel
        vehicles={liveVehicles}
        geofences={geofences}
        heightClassName="h-72 sm:h-88"
      />

      {hasPermission(PermissionCode.GEOFENCES_WRITE) ? (
        <Panel title={editingId ? 'Edit Geofence' : 'Create Geofence (Circle or Polygon)'}>
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-4">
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
              <select
                value={shapeType}
                onChange={(e) => setShapeType(e.target.value as GeofenceShapeType)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value={GeofenceShapeType.CIRCLE}>CIRCLE</option>
                <option value={GeofenceShapeType.POLYGON}>POLYGON</option>
              </select>
              <div className="flex gap-2">
                <Button type="submit">{editingId ? 'Save Changes' : 'Create Zone'}</Button>
                {editingId ? (
                  <Button type="button" variant="secondary" onClick={resetForm}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            </div>

            {shapeType === GeofenceShapeType.CIRCLE ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  type="number"
                  step="any"
                  required
                  value={centerLat}
                  onChange={(e) => setCenterLat(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Center Latitude"
                />
                <input
                  type="number"
                  step="any"
                  required
                  value={centerLng}
                  onChange={(e) => setCenterLng(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Center Longitude"
                />
                <input
                  type="number"
                  required
                  min={10}
                  value={radiusMeters}
                  onChange={(e) => setRadiusMeters(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Radius (meters)"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Polygon Vertices (one `lat, lng` per line, min 3 distinct vertices)
                </label>
                <textarea
                  rows={4}
                  value={polygonText}
                  onChange={(e) => setPolygonText(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
                />
              </div>
            )}
          </form>
        </Panel>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title={`Configured Zones (${geofences.length})`}
          rightAction={
            liveVehicles.length > 0 ? (
              <select
                aria-label="Vehicle to assign"
                value={assignVehicleId}
                onChange={(e) => setAssignVehicleId(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1 text-xs"
              >
                {liveVehicles.map((v) => (
                  <option key={v.vehicleId} value={v.vehicleId}>
                    {v.registrationNumber}
                  </option>
                ))}
              </select>
            ) : null
          }
        >
          {geofences.length === 0 ? (
            <EmptyState
              title="No geofences yet"
              description="Create a zone above to monitor vehicle boundaries."
            />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {geofences.map((gf) => (
                <li key={gf.id} className="space-y-2 py-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-semibold text-slate-900">{gf.name}</p>
                      <p className="text-xs text-slate-500">
                        {gf.shapeType} · {gf.zoneType} ·{' '}
                        {gf.shapeType === GeofenceShapeType.CIRCLE
                          ? `${gf.radiusMeters ?? 0} m`
                          : `${gf.polygonPoints?.length ?? 0} vertices`}{' '}
                        · Assigned vehicles: {gf.assignedVehicleIds.length}
                      </p>
                    </div>
                    <StatusBadge label={gf.isEnabled ? 'ACTIVE' : 'INACTIVE'} />
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <Button variant="secondary" onClick={() => void handleInspectSpatial(gf.id)}>
                      PostGIS Check
                    </Button>
                    {hasPermission(PermissionCode.GEOFENCES_WRITE) ? (
                      <>
                        <Button variant="secondary" onClick={() => handleEditSelect(gf)}>
                          Edit
                        </Button>
                        <Button variant="secondary" onClick={() => void handleToggleEnabled(gf)}>
                          {gf.isEnabled ? 'Disable' : 'Enable'}
                        </Button>
                        {assignVehicleId ? (
                          <Button variant="secondary" onClick={() => void handleAssignVehicle(gf.id)}>
                            Assign Selected Vehicle
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {spatialInspection ? (
            <div className="mt-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
              <p className="font-semibold">
                PostGIS Spatial Status — {spatialInspection.geofenceName}
              </p>
              <p className="mt-1">
                Inside: {spatialInspection.insideVehicleIds.length} | Outside:{' '}
                {spatialInspection.outsideVehicleIds.length}
              </p>
            </div>
          ) : null}
        </Panel>

        <Panel title={`Recent Entry/Exit Events (${events.length})`}>
          {events.length === 0 ? (
            <EmptyState
              title="No geofence events"
              description="Entry/exit transitions appear once vehicles cross assigned zones."
            />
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
