'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  FuelType,
  PermissionCode,
  type DriverView,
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

  const [registrationNumber, setRegistrationNumber] = useState('');
  const [name, setName] = useState('');
  const [vehicleType, setVehicleType] = useState('Heavy Truck');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('2025');
  const [fuelType, setFuelType] = useState<FuelType>(FuelType.DIESEL);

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
          vehicleType,
          manufacturer,
          model,
          year: Number(year),
          fuelType,
        },
      });
      setRegistrationNumber('');
      setName('');
      setManufacturer('');
      setModel('');
      setNotice('Vehicle added cleanly within organization quota.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create vehicle.');
    }
  };

  const handleAssignDriver = async (vehicleId: string, driverId: string) => {
    if (!driverId) return;
    setError(null);
    try {
      await apiCall(`/vehicles/${vehicleId}/assign-driver`, {
        method: 'POST',
        body: { driverId },
      });
      setNotice('Driver assigned to vehicle.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to assign driver.');
    }
  };

  const handleArchive = async (vehicleId: string) => {
    setError(null);
    try {
      await apiCall(`/vehicles/${vehicleId}`, { method: 'DELETE' });
      setNotice('Vehicle archived.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive vehicle.');
    }
  };

  const canWrite = hasPermission(PermissionCode.VEHICLES_WRITE);

  if (loading) return <LoadingState label="Loading vehicles..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Vehicles"
        description="Manage fleet vehicles, compliance expiries, driver assignments, and odometer readings."
      />

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel title="Add Vehicle">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <input
              required
              placeholder="Registration (MH-12-AB-1234)"
              value={registrationNumber}
              onChange={(e) => setRegistrationNumber(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Vehicle Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Manufacturer"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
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
                required
                min={1950}
                max={2100}
                value={year}
                onChange={(e) => setYear(e.target.value)}
                className="w-20 rounded-lg border border-slate-300 px-2 py-2 text-sm"
              />
              <input
                type="hidden"
                value={vehicleType}
                onChange={(e) => setVehicleType(e.target.value)}
              />
              <Button type="submit">Add</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Fleet Registry (${vehicles.length})`}>
        {vehicles.length === 0 ? (
          <EmptyState
            title="No vehicles registered"
            description="Add your first vehicle above to begin assigning drivers and GPS devices."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Registration</th>
                  <th className="px-4 py-3">Vehicle</th>
                  <th className="px-4 py-3">Odometer</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Assigned Driver</th>
                  {canWrite ? <th className="px-4 py-3">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vehicles.map((v) => (
                  <tr key={v.id}>
                    <td className="px-4 py-3 font-semibold text-slate-900">
                      {v.registrationNumber}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{v.name}</p>
                      <p className="text-xs text-slate-500">
                        {v.manufacturer} {v.model} ({v.year}) · {v.fuelType}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{v.odometerKm} km</td>
                    <td className="px-4 py-3">
                      <StatusBadge label={v.status} />
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {canWrite && drivers.length > 0 ? (
                        <select
                          aria-label={`Assign driver to ${v.registrationNumber}`}
                          value={v.assignedDriverId ?? ''}
                          onChange={(e) => void handleAssignDriver(v.id, e.target.value)}
                          className="rounded border border-slate-300 px-2 py-1 text-xs"
                        >
                          <option value="">{v.assignedDriverName ?? 'Unassigned'}</option>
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
                        <Button variant="danger" onClick={() => void handleArchive(v.id)}>
                          Archive
                        </Button>
                      </td>
                    ) : null}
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
