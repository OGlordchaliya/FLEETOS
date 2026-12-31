'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CompletenessStatus,
  DataOrigin,
  PermissionCode,
  type DriverView,
  type VehicleAssignmentHistoryView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  InfoBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function DriversPage() {
  const { apiCall, hasPermission } = useAuth();
  const [drivers, setDrivers] = useState<DriverView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [employeeId, setEmployeeId] = useState('');
  const [fullName, setFullName] = useState('');
  const [licenceNumber, setLicenceNumber] = useState('');
  const [licenceExpiry, setLicenceExpiry] = useState('');
  const [phone, setPhone] = useState('');

  const [editingDriverId, setEditingDriverId] = useState<string | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editLicenceNumber, setEditLicenceNumber] = useState('');
  const [editLicenceExpiry, setEditLicenceExpiry] = useState('');
  const [editAvailability, setEditAvailability] = useState('AVAILABLE');
  const [editEmployment, setEditEmployment] = useState('ACTIVE');

  const [historyDriverId, setHistoryDriverId] = useState<string | null>(null);
  const [assignmentHistory, setAssignmentHistory] = useState<
    Array<VehicleAssignmentHistoryView & { vehicleRegistration?: string }>
  >([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDrivers(await apiCall<DriverView[]>('/drivers'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load drivers.');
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
      await apiCall<DriverView>('/drivers', {
        method: 'POST',
        body: {
          employeeId,
          fullName,
          ...(licenceNumber.trim() ? { licenceNumber: licenceNumber.trim() } : {}),
          ...(licenceExpiry ? { licenceExpiry: new Date(licenceExpiry).toISOString() } : {}),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
        },
      });
      setEmployeeId('');
      setFullName('');
      setLicenceNumber('');
      setLicenceExpiry('');
      setPhone('');
      setNotice('Driver added independently; vehicle and compliance details can be completed later.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add driver.');
    }
  };

  const startEdit = (d: DriverView) => {
    setEditingDriverId(d.id);
    setEditFullName(d.fullName);
    setEditPhone(d.phone ?? '');
    setEditLicenceNumber(d.licenceNumber ?? '');
    setEditLicenceExpiry(d.licenceExpiry ? d.licenceExpiry.slice(0, 10) : '');
    setEditAvailability(d.availabilityStatus);
    setEditEmployment(d.employmentStatus);
  };

  const handleSaveEdit = async (e: React.FormEvent, driverId: string) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall(`/drivers/${driverId}`, {
        method: 'PATCH',
        body: {
          fullName: editFullName.trim(),
          ...(editPhone.trim() ? { phone: editPhone.trim() } : {}),
          ...(editLicenceNumber.trim() ? { licenceNumber: editLicenceNumber.trim() } : {}),
          ...(editLicenceExpiry ? { licenceExpiry: new Date(editLicenceExpiry).toISOString() } : {}),
          availabilityStatus: editAvailability,
          employmentStatus: editEmployment,
        },
      });
      setEditingDriverId(null);
      setNotice('Driver profile updated.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update driver.');
    }
  };

  const handleToggleHistory = async (driverId: string) => {
    if (historyDriverId === driverId) {
      setHistoryDriverId(null);
      setAssignmentHistory([]);
      return;
    }
    try {
      const history = await apiCall<
        Array<VehicleAssignmentHistoryView & { vehicleRegistration?: string }>
      >(`/drivers/${driverId}/assignments`);
      setHistoryDriverId(driverId);
      setAssignmentHistory(history);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load driver assignment history.');
    }
  };

  const handleArchive = async (driverId: string) => {
    setError(null);
    try {
      await apiCall(`/drivers/${driverId}`, { method: 'DELETE' });
      setNotice('Driver archived cleanly preserving trip & assignment history.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive driver.');
    }
  };

  const canWrite = hasPermission(PermissionCode.DRIVERS_WRITE);
  const anyRedacted = drivers.some((d) => d.piiRedacted);

  if (loading) return <LoadingState label="Loading drivers..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Drivers"
        description="Independent driver roster, licence compliance visibility, vehicle assignments, and RBAC-protected personal information."
      />

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}
      {anyRedacted ? (
        <InfoBanner message="Personal contact and licence numbers are redacted for your role (requires drivers:pii:read)." />
      ) : null}

      {canWrite ? (
        <Panel
          title="Add Driver (Progressive Onboarding)"
          subtitle="Employee ID and Full Name are sufficient initially; driving licence and phone can be supplied when verified."
        >
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <input
              required
              placeholder="Employee ID * (DRV-01)"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Full Name *"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Licence Number (optional)"
              value={licenceNumber}
              onChange={(e) => setLicenceNumber(e.target.value)}
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="date"
              aria-label="Licence Expiry (optional)"
              value={licenceExpiry}
              onChange={(e) => setLicenceExpiry(e.target.value)}
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Phone (optional)"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex items-center">
              <Button type="submit">Add Driver</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Driver Roster (${drivers.length})`}>
        {drivers.length === 0 ? (
          <EmptyState
            title="No drivers registered"
            description="Add drivers independently above; vehicles can be assigned later."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Driver</th>
                  <th className="px-4 py-3">PII & Licence</th>
                  <th className="px-4 py-3">Assigned Vehicle</th>
                  <th className="px-4 py-3">Status & Completeness</th>
                  {canWrite ? <th className="px-4 py-3">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {drivers.map((d) => (
                  <React.Fragment key={d.id}>
                    <tr>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-900">{d.employeeId}</span>
                          {d.dataOrigin === DataOrigin.DEMONSTRATION ? (
                            <StatusBadge label="DEMO" tone="warning" />
                          ) : null}
                        </div>
                        <p className="font-medium text-slate-800">{d.fullName}</p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>
                          {d.piiRedacted ? (
                            <StatusBadge label="PII REDACTED" tone="neutral" />
                          ) : d.licenceNumber ? (
                            <span>Licence: {d.licenceNumber}</span>
                          ) : (
                            <StatusBadge label="LICENCE PENDING" tone="danger" />
                          )}
                        </div>
                        <div className="mt-1">
                          {d.piiRedacted ? null : d.phone ? `Phone: ${d.phone}` : 'Phone pending'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        {d.assignedVehicleRegistration ?? 'Unassigned'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge label={d.availabilityStatus} />
                          <StatusBadge label={d.employmentStatus} tone="neutral" />
                          {d.completeness ? (
                            <StatusBadge
                              label={d.completeness.status}
                              tone={
                                d.completeness.hasRegulatoryRisk
                                  ? 'danger'
                                  : d.completeness.status === CompletenessStatus.COMPLETE
                                    ? 'success'
                                    : 'warning'
                              }
                            />
                          ) : null}
                        </div>
                        {d.completeness && d.completeness.status !== CompletenessStatus.COMPLETE ? (
                          <p className="mt-1 text-xs text-slate-600">
                            {d.completeness.summaryMessage}
                          </p>
                        ) : null}
                      </td>
                      {canWrite ? (
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1.5">
                            <Button variant="secondary" onClick={() => startEdit(d)}>
                              Edit
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => void handleToggleHistory(d.id)}
                            >
                              History
                            </Button>
                            <Button variant="danger" onClick={() => void handleArchive(d.id)}>
                              Archive
                            </Button>
                          </div>
                        </td>
                      ) : null}
                    </tr>

                    {editingDriverId === d.id ? (
                      <tr className="bg-slate-50">
                        <td colSpan={5} className="px-4 py-3">
                          <form
                            onSubmit={(e) => void handleSaveEdit(e, d.id)}
                            className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6"
                          >
                            <input
                              required
                              value={editFullName}
                              onChange={(e) => setEditFullName(e.target.value)}
                              placeholder="Full Name"
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <input
                              value={editLicenceNumber}
                              onChange={(e) => setEditLicenceNumber(e.target.value)}
                              placeholder="Licence Number"
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <input
                              type="date"
                              value={editLicenceExpiry}
                              onChange={(e) => setEditLicenceExpiry(e.target.value)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <input
                              value={editPhone}
                              onChange={(e) => setEditPhone(e.target.value)}
                              placeholder="Phone"
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <select
                              value={editAvailability}
                              onChange={(e) => setEditAvailability(e.target.value)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            >
                              <option value="AVAILABLE">AVAILABLE</option>
                              <option value="ON_TRIP">ON_TRIP</option>
                              <option value="OFF_DUTY">OFF_DUTY</option>
                            </select>
                            <div className="flex gap-1.5">
                              <select
                                value={editEmployment}
                                onChange={(e) => setEditEmployment(e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
                              >
                                <option value="ACTIVE">ACTIVE</option>
                                <option value="ON_LEAVE">ON_LEAVE</option>
                                <option value="SUSPENDED">SUSPENDED</option>
                              </select>
                              <Button type="submit">Save</Button>
                              <Button
                                variant="secondary"
                                onClick={() => setEditingDriverId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    ) : null}

                    {historyDriverId === d.id ? (
                      <tr className="bg-stone-50">
                        <td colSpan={5} className="px-4 py-3 text-xs">
                          <p className="font-semibold text-stone-800">
                            Vehicle Assignment History ({assignmentHistory.length})
                          </p>
                          {assignmentHistory.length === 0 ? (
                            <p className="mt-1 text-stone-500">No historical vehicle assignments.</p>
                          ) : (
                            <ul className="mt-1.5 space-y-1">
                              {assignmentHistory.map((h) => (
                                <li key={h.id} className="text-stone-700">
                                  <strong>{h.vehicleRegistration ?? h.vehicleId}</strong> ·{' '}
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
        )}
      </Panel>
    </div>
  );
}
