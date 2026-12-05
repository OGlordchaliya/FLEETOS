'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  DocumentEntityType,
  PermissionCode,
  type DocumentView,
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

export default function DocumentsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [docs, setDocs] = useState<DocumentView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [entityId, setEntityId] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('INSURANCE');
  const [mimeType, setMimeType] = useState('application/pdf');
  const [expiresAt, setExpiresAt] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [d, v] = await Promise.all([
        apiCall<DocumentView[]>('/documents'),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
      ]);
      setDocs(d);
      setVehicles(v);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load documents.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/documents', {
        method: 'POST',
        body: {
          entityType: DocumentEntityType.VEHICLE,
          entityId,
          title,
          category,
          mimeType,
          sizeBytes: 102400,
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        },
      });
      setTitle('');
      setNotice('Document metadata registered with private tenant storage key.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to register document.');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiCall(`/documents/${id}`, { method: 'DELETE' });
      setNotice('Document removed.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to delete document.');
    }
  };

  const canWrite = hasPermission(PermissionCode.DOCUMENTS_WRITE);
  if (loading) return <LoadingState label="Loading compliance documents..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Documents"
        description="Private, MIME-validated compliance certificates, insurance policies, and licences."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel title="Register Compliance Document">
          <form onSubmit={handleRegister} className="grid gap-3 sm:grid-cols-5">
            <select
              required
              value={entityId}
              onChange={(e) => setEntityId(e.target.value)}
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
              required
              placeholder="Document Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Category (INSURANCE)"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={mimeType}
              onChange={(e) => setMimeType(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="application/pdf">application/pdf</option>
              <option value="image/png">image/png</option>
              <option value="image/jpeg">image/jpeg</option>
            </select>
            <div className="flex gap-2">
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-2 py-2 text-sm"
              />
              <Button type="submit">Add</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Registered Documents (${docs.length})`}>
        {docs.length === 0 ? (
          <EmptyState title="No documents registered" description="Add vehicle or driver documents above." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-semibold text-slate-900">{d.title}</p>
                  <p className="text-xs text-slate-500">
                    {d.category} · {d.mimeType} ·{' '}
                    {d.expiresAt ? `Expires ${new Date(d.expiresAt).toLocaleDateString()}` : 'No expiry'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge label={d.entityType} tone="info" />
                  {canWrite ? (
                    <Button variant="danger" onClick={() => void handleDelete(d.id)}>
                      Delete
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
