'use client';

import React, { useEffect, useState } from 'react';
import {
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  timezone: string;
  createdAt: string;
}

export default function SuperAdminPage() {
  const { apiCall, session } = useAuth();
  const [organizations, setOrganizations] = useState<AdminOrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isSuperAdmin = session?.user.isPlatformSuperAdmin === true;

  useEffect(() => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }

    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const rows = await apiCall<AdminOrganizationRow[]>('/admin/organizations');
        if (active) setOrganizations(rows);
      } catch (err) {
        if (active) {
          setError(
            err instanceof ApiClientError ? err.message : 'Unable to load platform directory.',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiCall, isSuperAdmin]);

  if (!isSuperAdmin) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Platform Super Admin"
          description="Restricted audited console."
        />
        <ErrorBanner message="Forbidden: Platform Super Admin privilege is required to access this console." />
      </div>
    );
  }

  if (loading) return <LoadingState label="Loading audited platform directory..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform Super Admin"
        description="Read-only audited tenant metadata directory (every read records SUPER_ADMIN_TENANT_LIST). Zero tenant PII or secrets exposed."
      />
      {error ? <ErrorBanner message={error} /> : null}

      <Panel title={`Organizations (${organizations.length})`}>
        {organizations.length === 0 ? (
          <EmptyState
            title="No organizations returned"
            description="No tenant organizations matched the platform directory query."
          />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {organizations.map((org) => (
              <li key={org.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-slate-900">{org.name}</p>
                  <p className="text-xs text-slate-500">
                    slug: {org.slug} · tz: {org.timezone} · created:{' '}
                    {new Date(org.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <StatusBadge
                  label={org.status}
                  tone={org.status === 'ACTIVE' ? 'success' : 'warning'}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
