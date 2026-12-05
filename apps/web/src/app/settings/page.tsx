'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  PermissionCode,
  type AuditLogSummary,
  type MfaSetupResponse,
  type SubscriptionEntitlementsView,
} from '@fleetos/shared-types';
import {
  Button,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function SettingsPage() {
  const { apiCall, hasPermission, refreshSession, session } = useAuth();
  const [entitlements, setEntitlements] = useState<SubscriptionEntitlementsView | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogSummary[]>([]);
  const [mfaSetup, setMfaSetup] = useState<MfaSetupResponse | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ent, logs] = await Promise.all([
        apiCall<SubscriptionEntitlementsView>('/organizations/entitlements'),
        hasPermission(PermissionCode.AUDIT_READ)
          ? apiCall<AuditLogSummary[]>('/organizations/audit-logs?limit=25').catch(() => [])
          : Promise.resolve([]),
      ]);
      setEntitlements(ent);
      setAuditLogs(logs);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, [apiCall, hasPermission]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSetupMfa = async () => {
    setError(null);
    try {
      setMfaSetup(await apiCall<MfaSetupResponse>('/auth/mfa/setup', { method: 'POST' }));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to initialize MFA.');
    }
  };

  const handleEnableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/auth/mfa/enable', {
        method: 'POST',
        body: { totpCode: mfaCode },
      });
      setMfaSetup(null);
      setMfaCode('');
      setNotice('Multi-factor authentication enabled on your account.');
      await refreshSession();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Invalid TOTP code.');
    }
  };

  if (loading) return <LoadingState label="Loading settings & security..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings & Security"
        description="Subscription entitlements, multi-factor authentication, and organization audit trail."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Subscription & Plan Entitlements">
          {entitlements ? (
            <div className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">{entitlements.planTier}</span>
                <StatusBadge label={entitlements.status} />
              </div>
              <div className="space-y-2 text-xs text-slate-600">
                <p>
                  Vehicles: <strong>{entitlements.usage.vehicles}</strong> /{' '}
                  {entitlements.limits.maxVehicles}
                </p>
                <p>
                  Users: <strong>{entitlements.usage.users}</strong> /{' '}
                  {entitlements.limits.maxUsers}
                </p>
                <p>GPS Device Limit: {entitlements.limits.maxGpsDevices}</p>
                <p>Telemetry Retention: {entitlements.limits.telemetryRetentionDays} days</p>
              </div>
            </div>
          ) : null}
        </Panel>

        <Panel title="Account Multi-Factor Authentication (TOTP)">
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-700">MFA Status</span>
              <StatusBadge
                label={session?.user.mfaEnabled ? 'ENABLED' : 'DISABLED'}
                tone={session?.user.mfaEnabled ? 'success' : 'warning'}
              />
            </div>

            {!session?.user.mfaEnabled && !mfaSetup ? (
              <Button onClick={() => void handleSetupMfa()}>Setup Authenticator App</Button>
            ) : null}

            {mfaSetup ? (
              <form onSubmit={handleEnableMfa} className="space-y-3 rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-700">
                  Manual secret key (keep private):{' '}
                  <code className="font-mono font-semibold">{mfaSetup.manualEntryKey}</code>
                </p>
                <div className="flex gap-2">
                  <input
                    required
                    pattern="\d{6}"
                    placeholder="Enter 6-digit code"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                  <Button type="submit">Verify & Enable</Button>
                </div>
              </form>
            ) : null}
          </div>
        </Panel>
      </div>

      {hasPermission(PermissionCode.AUDIT_READ) ? (
        <Panel title={`Recent Organization Audit Logs (${auditLogs.length})`}>
          {auditLogs.length === 0 ? (
            <p className="text-sm text-slate-500">No audit events recorded yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {auditLogs.map((log) => (
                <li key={log.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-semibold text-slate-900">{log.action}</span>{' '}
                    <span className="text-slate-500">({log.resourceType})</span>
                  </div>
                  <span className="text-slate-500">
                    {new Date(log.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
