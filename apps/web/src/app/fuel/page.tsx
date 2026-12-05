'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  FuelDataSource,
  PermissionCode,
  type FuelRecordView,
  type FuelSummaryView,
  type VehicleView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  KpiCard,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function FuelPage() {
  const { apiCall, hasPermission } = useAuth();
  const [records, setRecords] = useState<FuelRecordView[]>([]);
  const [summary, setSummary] = useState<FuelSummaryView | null>(null);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [vehicleId, setVehicleId] = useState('');
  const [liters, setLiters] = useState('');
  const [costAmount, setCostAmount] = useState('');
  const [odometerKm, setOdometerKm] = useState('');
  const [dataSource, setDataSource] = useState<FuelDataSource>(FuelDataSource.MANUAL_ENTRY);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, s, v] = await Promise.all([
        apiCall<FuelRecordView[]>('/fuel'),
        apiCall<FuelSummaryView>('/fuel/summary'),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
      ]);
      setRecords(r);
      setSummary(s);
      setVehicles(v);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load fuel records.');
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
      await apiCall('/fuel', {
        method: 'POST',
        body: {
          vehicleId,
          liters: Number(liters),
          costAmount: Number(costAmount),
          odometerKm: Number(odometerKm),
          dataSource,
          isEstimated: false,
        },
      });
      setLiters('');
      setCostAmount('');
      setOdometerKm('');
      setNotice('Fuel entry recorded.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to record fuel entry.');
    }
  };

  if (loading) return <LoadingState label="Loading fuel logs..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fuel Management"
        description="Track fuel purchases, cost per km, and efficiency with explicit sensor vs. manual source labels."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {summary ? (
        <div className="grid gap-4 sm:grid-cols-4">
          <KpiCard label="Total Fuel" value={`${summary.totalLiters} L`} />
          <KpiCard label="Total Expense" value={summary.totalCost} />
          <KpiCard
            label="Efficiency"
            value={summary.averageKmPerLiter !== null ? `${summary.averageKmPerLiter} km/L` : '—'}
          />
          <KpiCard
            label="Cost / km"
            value={summary.costPerKm !== null ? summary.costPerKm : '—'}
            tone={summary.containsEstimatedData ? 'warning' : 'neutral'}
            hint={summary.containsEstimatedData ? 'Includes estimated entries' : 'Measured / logged'}
          />
        </div>
      ) : null}

      {hasPermission(PermissionCode.FUEL_WRITE) ? (
        <Panel title="Log Fuel Entry">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-5">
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
            <input
              type="number"
              step="0.01"
              required
              placeholder="Liters"
              value={liters}
              onChange={(e) => setLiters(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              step="0.01"
              required
              placeholder="Cost"
              value={costAmount}
              onChange={(e) => setCostAmount(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              step="0.1"
              required
              placeholder="Odometer (km)"
              value={odometerKm}
              onChange={(e) => setOdometerKm(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <select
                value={dataSource}
                onChange={(e) => setDataSource(e.target.value as FuelDataSource)}
                className="flex-1 rounded-lg border border-slate-300 px-2 py-2 text-xs"
              >
                {Object.values(FuelDataSource).map((ds) => (
                  <option key={ds} value={ds}>
                    {ds}
                  </option>
                ))}
              </select>
              <Button type="submit">Add</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Fuel History (${records.length})`}>
        {records.length === 0 ? (
          <EmptyState title="No fuel records yet" description="Log fuel purchases above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Liters</th>
                  <th className="px-4 py-3">Cost</th>
                  <th className="px-4 py-3">Odometer</th>
                  <th className="px-4 py-3">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {records.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 text-slate-700">
                      {new Date(r.recordedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">{r.liters} L</td>
                    <td className="px-4 py-3 text-slate-700">
                      {r.costAmount} {r.currency}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{r.odometerKm} km</td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1.5">
                        <StatusBadge label={r.dataSource} tone="info" />
                        {r.isEstimated ? <StatusBadge label="ESTIMATE" tone="warning" /> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
