'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  DocumentEntityType,
  DocumentScanStatus,
  PermissionCode,
  type DocumentView,
  type VehicleView,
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

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function scanBadgeTone(status?: DocumentScanStatus) {
  if (status === DocumentScanStatus.CLEAN) return 'success' as const;
  if (status === DocumentScanStatus.INFECTED || status === DocumentScanStatus.SCAN_FAILED) {
    return 'danger' as const;
  }
  return 'warning' as const;
}

export default function DocumentsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [docs, setDocs] = useState<DocumentView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [entityId, setEntityId] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('INSURANCE');
  const [mimeType, setMimeType] = useState('application/pdf');
  const [expiresAt, setExpiresAt] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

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

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!selectedFile) {
      setError('Select a file to upload (magic-byte signature is verified server-side).');
      return;
    }

    setUploading(true);
    try {
      const contentBase64 = await fileToBase64(selectedFile);
      const created = await apiCall<DocumentView>('/documents/upload', {
        method: 'POST',
        body: {
          entityType: DocumentEntityType.VEHICLE,
          entityId,
          title,
          category,
          mimeType,
          contentBase64,
          ...(expiresAt ? { expiresAt: new Date(`${expiresAt}T23:59:59.999Z`).toISOString() } : {}),
        },
      });
      setTitle('');
      setSelectedFile(null);
      setNotice(
        `Uploaded "${created.title}" (${created.sizeBytes} bytes). Scan status: ${created.scanStatus ?? 'QUARANTINED'}.`,
      );
      await load();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to upload document.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (doc: DocumentView) => {
    setError(null);
    try {
      const res = await apiCall<{ url: string; expiresAt: string }>(
        `/documents/${doc.id}/download-url`,
      );
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Download blocked (document must be CLEAN scanned and S3/MinIO configured).',
      );
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setNotice(null);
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
        description="Private tenant-scoped storage with binary magic-byte validation and fail-closed antivirus quarantine."
      />
      <InfoBanner message="Uploads require S3/MinIO configuration (STORAGE_ENDPOINT/S3_ENDPOINT). Unscanned or failed-scan documents stay QUARANTINED and cannot be downloaded until an active AV scanner marks them CLEAN." />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel title="Upload Compliance Document">
          <form onSubmit={handleUpload} className="grid gap-3 sm:grid-cols-6">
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
              <option value="image/webp">image/webp</option>
              <option value="text/csv">text/csv</option>
            </select>
            <input
              required
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.csv"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
            />
            <div className="flex gap-2">
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2 py-2 text-sm"
              />
              <Button type="submit" disabled={uploading}>
                {uploading ? 'Uploading...' : 'Upload'}
              </Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Registered Documents (${docs.length})`}>
        {docs.length === 0 ? (
          <EmptyState title="No documents registered" description="Upload vehicle or driver documents above." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {docs.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-slate-900">{d.title}</p>
                  <p className="text-xs text-slate-500">
                    {d.category} · {d.mimeType} · {d.sizeBytes} bytes ·{' '}
                    {d.expiresAt ? `Expires ${new Date(d.expiresAt).toLocaleDateString()}` : 'No expiry'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge label={d.entityType} tone="info" />
                  <StatusBadge
                    label={d.scanStatus ?? DocumentScanStatus.PENDING_SCAN}
                    tone={scanBadgeTone(d.scanStatus)}
                  />
                  <Button
                    variant="secondary"
                    disabled={!d.downloadAllowed}
                    onClick={() => void handleDownload(d)}
                  >
                    Download
                  </Button>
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
