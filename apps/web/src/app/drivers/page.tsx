'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { PermissionCode, type DriverView } from '@fleetos/shared-types';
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
  const [phone, setPhone] = useState('');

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
          licenceNumber,
          ...(phone ? { phone } : {}),
        },
      });
      setEmployeeId('');
      setFullName('');
      setLicenceNumber('');
      setPhone('');
      setNotice('Driver added.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add driver.');
    }
  };

  const canWrite = hasPermission(PermissionCode.DRIVERS_WRITE);
  const anyRedacted = drivers.some((d) => d.piiRedacted);

  if (loading) return <LoadingState label="Loading drivers..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Drivers"
        description="Driver roster, licence tracking, and RBAC-protected personal information."
      />

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}
      {anyRedacted ? (
        <InfoBanner message="Personal contact and licence numbers are redacted for your role (requires drivers:pii:read)." />
      ) : null}

      {canWrite ? (
        <Panel title="Add Driver">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-5">
            <input
              required
              placeholder="Employee ID (DRV-01)"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Full Name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Licence Number"
              value={licenceNumber}
              onChange={(e) => setLicenceNumber(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="Phone (optional)"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <Button type="submit">Add Driver</Button>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Driver Roster (${drivers.length})`}>
        {drivers.length === 0 ? (
          <EmptyState title="No drivers registered" description="Add drivers to assign vehicles and trips." />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Employee ID</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Phone</th>
                  <th className="px-4 py-3">Licence</th>
                  <th className="px-4 py-3">Availability</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {drivers.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-3 font-semibold text-slate-900">{d.employeeId}</td>
                    <td className="px-4 py-3 font-medium text-slate-800">{d.fullName}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {d.piiRedacted ? <StatusBadge label="PII REDACTED" tone="neutral" /> : d.phone ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {d.piiRedacted
                        ? <StatusBadge label="PII REDACTED" tone="neutral" />
                        : d.licenceNumber}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge label={d.availabilityStatus} />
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
