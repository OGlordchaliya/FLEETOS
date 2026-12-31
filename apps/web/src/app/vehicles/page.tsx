'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CompletenessStatus,
  DataOrigin,
  FuelType,
  PermissionCode,
  VehicleStatus,
  type DriverView,
  type VehicleAssignmentHistoryView,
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

export default function VehiclesPage() {
  const { apiCall, hasPermission } = useAuth();
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [drivers, setDrivers] = useState<DriverView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [completenessFilter, setCompletenessFilter] = useState('ALL');

  const [registrationNumber, setRegistrationNumber] = useState('');
  const [name, setName] = useState('');
  const [vehicleType, setVehicleType] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [fuelType, setFuelType] = useState<FuelType>(FuelType.DIESEL);
  const [odometerKm, setOdometerKm] = useState('');

  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editStatus, setEditStatus] = useState<VehicleStatus>(VehicleStatus.ACTIVE);
  const [editOdometer, setEditOdometer] = useState('');
  const [editManufacturer, setEditManufacturer] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editYear, setEditYear] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [historyVehicleId, setHistoryVehicleId] = useState<string | null>(null);
  const [assignmentHistory, setAssignmentHistory] = useState<VehicleAssignmentHistoryView[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [v, d] = await Promise.all([
        apiCall<VehicleView[]>('/vehicles'),
        apiCall<DriverView[]>('/drivers').catch(() => []),
      ]);
      setVehicles(v);
      setDrivers(d);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load vehicles.');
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
      await apiCall<VehicleView>('/vehicles', {
        method: 'POST',
        body: {
          registrationNumber,
          name,
          ...(vehicleType.trim() ? { vehicleType: vehicleType.trim() } : {}),
          ...(manufacturer.trim() ? { manufacturer: manufacturer.trim() } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
          ...(year.trim() ? { year: Number(year) } : {}),
          ...(odometerKm.trim() ? { odometerKm: Number(odometerKm) } : {}),
          fuelType,
        },
      });
      setRegistrationNumber('');
      setName('');
      setVehicleType('');
      setManufacturer('');
      setModel('');
      setYear('');
      setOdometerKm('');
      setNotice(
        'Vehicle added progressively. Driver, GPS tracker, and optional specs can be attached anytime.',
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create vehicle.');
    }
  };

  const handleAssignOrUnassignDriver = async (vehicleId: string, driverId: string) => {
    setError(null);
    setNotice(null);
    try {
      if (!driverId) {
        await apiCall(`/vehicles/${vehicleId}/unassign-driver`, { method: 'POST' });
        setNotice('Driver unassigned while preserving assignment history.');
      } else {
        await apiCall(`/vehicles/${vehicleId}/assign-driver`, {
          method: 'POST',
          body: { driverId },
        });
        setNotice('Driver assigned to vehicle.');
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update driver assignment.');
    }
  };

  const startEditing = (v: VehicleView) => {
    setEditingVehicleId(v.id);
    setEditName(v.name);
    setEditStatus(v.status);
    setEditOdometer(String(v.odometerKm));
    setEditManufacturer(v.manufacturer ?? '');
    setEditModel(v.model ?? '');
    setEditYear(v.year !== null ? String(v.year) : '');
  };

  const handleSaveEdit = async (e: React.FormEvent, vehicleId: string) => {
    e.preventDefault();
    setSavingEdit(true);
    setError(null);
    setNotice(null);
    try {
      await apiCall<VehicleView>(`/vehicles/${vehicleId}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          status: editStatus,
          odometerKm: Number(editOdometer),
          manufacturer: editManufacturer.trim() || null,
          model: editModel.trim() || null,
          year: editYear.trim() ? Number(editYear) : null,
        },
      });
      setEditingVehicleId(null);
      setNotice('Vehicle profile updated.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update vehicle.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleHistory = async (vehicleId: string) => {
    if (historyVehicleId === vehicleId) {
      setHistoryVehicleId(null);
      setAssignmentHistory([]);
      return;
    }
    try {
      const history = await apiCall<VehicleAssignmentHistoryView[]>(
        `/vehicles/${vehicleId}/assignments`,
      );
      setHistoryVehicleId(vehicleId);
      setAssignmentHistory(history);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load assignment history.');
    }
  };

  const handleArchive = async (vehicleId: string) => {
    setError(null);
    try {
      await apiCall(`/vehicles/${vehicleId}`, { method: 'DELETE' });
      setNotice('Vehicle archived safely preserving history.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive vehicle.');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vehicles.filter((v) => {
      if (statusFilter !== 'ALL' && v.status !== statusFilter) return false;
      if (
        completenessFilter !== 'ALL' &&
        (v.completeness?.status ?? CompletenessStatus.COMPLETE) !== completenessFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        v.registrationNumber.toLowerCase().includes(q) ||
        v.name.toLowerCase().includes(q) ||
        (v.manufacturer ?? '').toLowerCase().includes(q) ||
        (v.model ?? '').toLowerCase().includes(q)
      );
    });
  }, [completenessFilter, search, statusFilter, vehicles]);

  const canWrite = hasPermission(PermissionCode.VEHICLES_WRITE);

  if (loading) return <LoadingState label="Loading vehicles..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Vehicles"
        description="Register vehicles progressively (only registration and name required upfront), track completeness, and manage driver & GPS pairing."
        actions={
          <Link
            href="/inbox"
            className="rounded-xl border border-[#dcd7d0] bg-white px-3.5 py-2 text-xs font-semibold text-[#111111] hover:bg-stone-50"
          >
            Resolve Pending in Inbox →
          </Link>
        }
      />

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel
          title="Add Vehicle (Progressive Onboarding)"
          subtitle="Registration number and display name are sufficient to start; specifications, driver, and GPS tracker can be added later."
        >
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              required
              placeholder="Registration * (e.g. MH-12-AB-1234)"
              value={registrationNumber}
              onChange={(e) => setRegistrationNumber(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Vehicle Name * (e.g. Convoy Hauler 01)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Vehicle Type (optional, e.g. Heavy Truck)"
              value={vehicleType}
              onChange={(e) => setVehicleType(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Manufacturer (optional)"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Model (optional)"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min={1950}
              max={2100}
              placeholder="Year (optional)"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Fuel Type"
              value={fuelType}
              onChange={(e) => setFuelType(e.target.value as FuelType)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {Object.values(FuelType).map((ft) => (
                <option key={ft} value={ft}>
                  {ft}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                type="number"
                min={0}
                placeholder="Odometer km (0)"
                value={odometerKm}
                onChange={(e) => setOdometerKm(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <Button type="submit">Add Vehicle</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search registration, name, make, model..."
          className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <select
          aria-label="Filter vehicle status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="ALL">All vehicle statuses</option>
          {Object.values(VehicleStatus)
            .filter((s) => s !== VehicleStatus.ARCHIVED)
            .map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
        </select>
        <select
          aria-label="Filter completeness status"
          value={completenessFilter}
          onChange={(e) => setCompletenessFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="ALL">All completeness states</option>
          {Object.values(CompletenessStatus).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      <Panel title={`Fleet Registry (${filtered.length} of ${vehicles.length})`}>
        {filtered.length === 0 ? (
          <EmptyState
            title="No matching vehicles"
            description="Register your first vehicle above without waiting for drivers or GPS hardware."
          />
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                  <tr>
                    <th className="px-4 py-3">Vehicle</th>
                    <th className="px-4 py-3">Status & Completeness</th>
                    <th className="px-4 py-3">GPS State</th>
                    <th className="px-4 py-3">Assigned Driver</th>
                    {canWrite ? <th className="px-4 py-3">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((v) => (
                    <React.Fragment key={v.id}>
                      <tr>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900">
                              {v.registrationNumber}
                            </span>
                            {v.dataOrigin === DataOrigin.DEMONSTRATION ? (
                              <StatusBadge label="DEMO" tone="warning" />
                            ) : null}
                          </div>
                          <p className="font-medium text-slate-800">{v.name}</p>
                          <p className="text-xs text-slate-500">
                            {v.manufacturer ?? 'Make pending'} {v.model ?? ''}
                            {v.year ? ` (${v.year})` : ''} · {v.vehicleType} · {v.odometerKm} km
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            <StatusBadge label={v.status} />
                            {v.completeness ? (
                              <StatusBadge
                                label={v.completeness.status}
                                tone={
                                  v.completeness.hasRegulatoryRisk
                                    ? 'danger'
                                    : v.completeness.status === CompletenessStatus.COMPLETE
                                      ? 'success'
                                      : 'warning'
                                }
                              />
                            ) : null}
                          </div>
                          {v.completeness && v.completeness.status !== CompletenessStatus.COMPLETE ? (
                            <p className="mt-1 text-xs text-slate-600">
                              {v.completeness.summaryMessage}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <StatusBadge
                            label={v.locationClassification ?? 'NOT_CONFIGURED'}
                            tone={
                              v.locationClassification === 'LIVE'
                                ? 'success'
                                : v.locationClassification === 'STALE' ||
                                    v.locationClassification === 'LAST_KNOWN'
                                  ? 'warning'
                                  : v.locationClassification === 'OFFLINE'
                                    ? 'danger'
                                    : 'neutral'
                            }
                          />
                          <p className="mt-1 text-slate-500">
                            {v.primaryDeviceIdentifier
                              ? `Device: ${v.primaryDeviceIdentifier}`
                              : 'No GPS paired'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {canWrite ? (
                            <select
                              aria-label={`Assign driver to ${v.registrationNumber}`}
                              value={v.assignedDriverId ?? ''}
                              onChange={(e) =>
                                void handleAssignOrUnassignDriver(v.id, e.target.value)
                              }
                              className="rounded border border-slate-300 px-2 py-1 text-xs"
                            >
                              <option value="">Unassigned</option>
                              {drivers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.fullName} ({d.employeeId})
                                </option>
                              ))}
                            </select>
                          ) : (
                            v.assignedDriverName ?? 'Unassigned'
                          )}
                        </td>
                        {canWrite ? (
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1.5">
                              <Button variant="secondary" onClick={() => startEditing(v)}>
                                Edit
                              </Button>
                              <Button
                                variant="secondary"
                                onClick={() => void handleToggleHistory(v.id)}
                              >
                                History
                              </Button>
                              <Button variant="danger" onClick={() => void handleArchive(v.id)}>
                                Archive
                              </Button>
                            </div>
                          </td>
                        ) : null}
                      </tr>

                      {editingVehicleId === v.id ? (
                        <tr className="bg-slate-50">
                          <td colSpan={5} className="px-4 py-3">
                            <form
                              onSubmit={(e) => void handleSaveEdit(e, v.id)}
                              className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6"
                            >
                              <input
                                required
                                aria-label="Edit vehicle name"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                              <select
                                aria-label="Edit vehicle status"
                                value={editStatus}
                                onChange={(e) => setEditStatus(e.target.value as VehicleStatus)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              >
                                {Object.values(VehicleStatus)
                                  .filter((s) => s !== VehicleStatus.ARCHIVED)
                                  .map((s) => (
                                    <option key={s} value={s}>
                                      {s}
                                    </option>
                                  ))}
                              </select>
                              <input
                                type="number"
                                min={0}
                                aria-label="Edit odometer"
                                value={editOdometer}
                                onChange={(e) => setEditOdometer(e.target.value)}
                                placeholder="Odometer km"
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                              <input
                                value={editManufacturer}
                                onChange={(e) => setEditManufacturer(e.target.value)}
                                placeholder="Manufacturer"
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                              <input
                                value={editModel}
                                onChange={(e) => setEditModel(e.target.value)}
                                placeholder="Model"
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                              <div className="flex gap-1.5">
                                <input
                                  type="number"
                                  min={1950}
                                  max={2100}
                                  value={editYear}
                                  onChange={(e) => setEditYear(e.target.value)}
                                  placeholder="Year"
                                  className="w-20 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
                                />
                                <Button type="submit" disabled={savingEdit}>
                                  {savingEdit ? 'Saving...' : 'Save'}
                                </Button>
                                <Button
                                  variant="secondary"
                                  onClick={() => setEditingVehicleId(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </form>
                          </td>
                        </tr>
                      ) : null}

                      {historyVehicleId === v.id ? (
                        <tr className="bg-stone-50">
                          <td colSpan={5} className="px-4 py-3 text-xs">
                            <p className="font-semibold text-stone-800">
                              Driver Assignment History ({assignmentHistory.length})
                            </p>
                            {assignmentHistory.length === 0 ? (
                              <p className="mt-1 text-stone-500">No historical driver assignments.</p>
                            ) : (
                              <ul className="mt-1.5 space-y-1">
                                {assignmentHistory.map((h) => (
                                  <li key={h.id} className="text-stone-700">
                                    <strong>{h.driverName}</strong> ({h.driverEmployeeId}) ·{' '}
                                    Assigned {new Date(h.assignedAt).toLocaleString()}
                                    {h.unassignedAt
                                      ? ` → Unassigned ${new Date(h.unassignedAt).toLocaleString()}`
                                      : ' (ACTIVE)'}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
