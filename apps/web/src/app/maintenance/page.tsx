'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  MaintenanceType,
  PermissionCode,
  type MaintenanceRecordView,
  type VehicleView,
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

interface ScheduleRow {
  id: string;
  vehicleId: string;
  title: string;
  nextDueDate: string | null;
  nextDueOdometerKm: number | null;
  isDueNow: boolean;
}

export default function MaintenancePage() {
  const { apiCall, hasPermission } = useAuth();
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [records, setRecords] = useState<MaintenanceRecordView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [vehicleId, setVehicleId] = useState('');
  const [type, setType] = useState<MaintenanceType>(MaintenanceType.PREVENTIVE);
  const [description, setDescription] = useState('');
  const [partsCost, setPartsCost] = useState('0');
  const [laborCost, setLaborCost] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, r, v] = await Promise.all([
        apiCall<ScheduleRow[]>('/maintenance/schedules'),
        apiCall<MaintenanceRecordView[]>('/maintenance/records'),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
      ]);
      setSchedules(s);
      setRecords(r);
      setVehicles(v);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load maintenance.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/maintenance/records', {
        method: 'POST',
        body: {
          vehicleId,
          type,
          description,
          partsCost: Number(partsCost),
          laborCost: Number(laborCost),
        },
      });
      setDescription('');
      setPartsCost('0');
      setLaborCost('0');
      setNotice('Maintenance record logged.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save maintenance record.');
    }
  };

  if (loading) return <LoadingState label="Loading maintenance data..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Maintenance"
        description="Manage preventive schedules, due alerts, repair records, and service costs."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {hasPermission(PermissionCode.MAINTENANCE_WRITE) ? (
        <Panel title="Log Service or Repair Record">
          <form onSubmit={handleCreateRecord} className="grid gap-3 sm:grid-cols-5">
            <select
              required
              value={vehicleId}
              onChange={(e) => setVehicleId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select Vehicle...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.registrationNumber}
                </option>
              ))}
            </select>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as MaintenanceType)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {Object.values(MaintenanceType).map((mt) => (
                <option key={mt} value={mt}>
                  {mt}
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Service Description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="Parts Cost"
              value={partsCost}
              onChange={(e) => setPartsCost(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                type="number"
                min={0}
                step="0.01"
                placeholder="Labor"
                value={laborCost}
                onChange={(e) => setLaborCost(e.target.value)}
                className="w-24 rounded-lg border border-slate-300 px-2 py-2 text-sm"
              />
              <Button type="submit">Log</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title={`Service Schedules (${schedules.length})`}>
          {schedules.length === 0 ? (
            <EmptyState title="No maintenance schedules" description="Preventive odometer/date reminders appear here." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {schedules.map((s) => (
                <li key={s.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{s.title}</p>
                    <p className="text-xs text-slate-500">
                      Due: {s.nextDueDate ? new Date(s.nextDueDate).toLocaleDateString() : '—'} |{' '}
                      {s.nextDueOdometerKm ?? '—'} km
                    </p>
                  </div>
                  <StatusBadge
                    label={s.isDueNow ? 'DUE NOW' : 'SCHEDULED'}
                    tone={s.isDueNow ? 'danger' : 'info'}
                  />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`Maintenance History (${records.length})`}>
          {records.length === 0 ? (
            <EmptyState title="No maintenance records" description="Service logs will appear here." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {records.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{r.description}</p>
                    <p className="text-xs text-slate-500">
                      {r.type} · {new Date(r.servicedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="font-semibold text-slate-900">{r.totalCost}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
