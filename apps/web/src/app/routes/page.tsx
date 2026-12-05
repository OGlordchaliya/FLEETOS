'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { PermissionCode, type RouteView } from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function RoutesPage() {
  const { apiCall, hasPermission } = useAuth();
  const [routes, setRoutes] = useState<RouteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [originLabel, setOriginLabel] = useState('');
  const [destinationLabel, setDestinationLabel] = useState('');
  const [plannedDistanceKm, setPlannedDistanceKm] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRoutes(await apiCall<RouteView[]>('/routes'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load routes.');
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
      await apiCall('/routes', {
        method: 'POST',
        body: {
          name,
          originLabel,
          destinationLabel,
          ...(plannedDistanceKm ? { plannedDistanceKm: Number(plannedDistanceKm) } : {}),
        },
      });
      setName('');
      setOriginLabel('');
      setDestinationLabel('');
      setPlannedDistanceKm('');
      setNotice('Route template saved.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create route.');
    }
  };

  if (loading) return <LoadingState label="Loading routes..." />;

  return (
    <div className="space-y-6">
      <PageHeader title="Routes" description="Reusable corridor templates for trip dispatch." />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {hasPermission(PermissionCode.TRIPS_WRITE) ? (
        <Panel title="Create Route Template">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-4">
            <input
              required
              placeholder="Route Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Origin Hub"
              value={originLabel}
              onChange={(e) => setOriginLabel(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Destination Hub"
              value={destinationLabel}
              onChange={(e) => setDestinationLabel(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                type="number"
                placeholder="Dist (km)"
                value={plannedDistanceKm}
                onChange={(e) => setPlannedDistanceKm(e.target.value)}
                className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <Button type="submit">Save</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Saved Routes (${routes.length})`}>
        {routes.length === 0 ? (
          <EmptyState title="No routes defined" description="Create recurring corridors above." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {routes.map((r) => (
              <li key={r.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-semibold text-slate-900">{r.name}</p>
                  <p className="text-xs text-slate-600">
                    {r.originLabel} → {r.destinationLabel}
                  </p>
                </div>
                <span className="text-xs font-medium text-slate-700">
                  {r.plannedDistanceKm !== null ? `${r.plannedDistanceKm} km` : '—'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
