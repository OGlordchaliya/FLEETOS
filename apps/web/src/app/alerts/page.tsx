'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { PermissionCode, type AlertView } from '@fleetos/shared-types';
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

export default function AlertsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [alerts, setAlerts] = useState<AlertView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAlerts(await apiCall<AlertView[]>('/alerts'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load alerts.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleResolve = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiCall(`/alerts/${id}/resolve`, { method: 'POST' });
      setNotice('Alert marked as resolved.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to resolve alert.');
    }
  };

  const canManage = hasPermission(PermissionCode.ALERTS_MANAGE);
  if (loading) return <LoadingState label="Loading alerts..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Alerts & Notifications"
        description="Deduplicated operational alerts across GPS devices, geofences, maintenance, and compliance."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <Panel title={`Alerts (${alerts.length})`}>
        {alerts.length === 0 ? (
          <EmptyState title="All clear" description="No open or historical alerts for this organization." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <StatusBadge label={a.priority} />
                    <StatusBadge label={a.status} />
                    <span className="text-xs font-semibold text-slate-600">{a.type}</span>
                  </div>
                  <p className="mt-1 font-medium text-slate-900">{a.description}</p>
                  <p className="text-xs text-slate-500">
                    Triggered: {new Date(a.triggeredAt).toLocaleString()}
                  </p>
                </div>
                {canManage && a.status !== 'RESOLVED' ? (
                  <Button variant="secondary" onClick={() => void handleResolve(a.id)}>
                    Resolve
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
