'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertPriority,
  PermissionCode,
  type AuditLogSummary,
  type MfaSetupResponse,
  type OrganizationSummary,
  type SubscriptionEntitlementsView,
  type UserSessionView,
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

interface NotificationPreferencesState {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  pushEnabled: boolean;
  minPriority: AlertPriority;
}

export default function SettingsPage() {
  const { apiCall, hasPermission, refreshSession, session } = useAuth();
  const [entitlements, setEntitlements] = useState<SubscriptionEntitlementsView | null>(null);
  const [orgName, setOrgName] = useState('');
  const [orgTimezone, setOrgTimezone] = useState('UTC');
  const [orgCurrency, setOrgCurrency] = useState('USD');
  const [orgDistanceUnit, setOrgDistanceUnit] = useState<'KM' | 'MI'>('KM');
  const [orgContactEmail, setOrgContactEmail] = useState('');
  const [orgContactPhone, setOrgContactPhone] = useState('');
  const [orgCountryCode, setOrgCountryCode] = useState('');
  const [orgFleetSizeTarget, setOrgFleetSizeTarget] = useState('');
  const [savingOrg, setSavingOrg] = useState(false);

  const [auditLogs, setAuditLogs] = useState<AuditLogSummary[]>([]);
  const [sessions, setSessions] = useState<UserSessionView[]>([]);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferencesState>({
    inAppEnabled: true,
    emailEnabled: true,
    pushEnabled: false,
    minPriority: AlertPriority.MEDIUM,
  });
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [mfaSetup, setMfaSetup] = useState<MfaSetupResponse | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ent, orgProfile, logs, activeSessions, prefs] = await Promise.all([
        apiCall<SubscriptionEntitlementsView>('/organizations/entitlements'),
        apiCall<OrganizationSummary>('/organizations/current').catch(() => null),
        hasPermission(PermissionCode.AUDIT_READ)
          ? apiCall<AuditLogSummary[]>('/organizations/audit-logs?limit=25').catch(() => [])
          : Promise.resolve([]),
        apiCall<UserSessionView[]>('/auth/sessions').catch(() => []),
        apiCall<NotificationPreferencesState>('/notifications/preferences').catch(() => null),
      ]);
      setEntitlements(ent);
      if (orgProfile) {
        setOrgName(orgProfile.name);
        setOrgTimezone(orgProfile.timezone);
        setOrgCurrency(orgProfile.currency);
        setOrgDistanceUnit(orgProfile.distanceUnit);
        setOrgContactEmail(orgProfile.contactEmail ?? '');
        setOrgContactPhone(orgProfile.contactPhone ?? '');
        setOrgCountryCode(orgProfile.countryCode ?? '');
        setOrgFleetSizeTarget(
          orgProfile.fleetSizeTarget !== null && orgProfile.fleetSizeTarget !== undefined
            ? String(orgProfile.fleetSizeTarget)
            : '',
        );
      }
      setAuditLogs(logs);
      setSessions(activeSessions);
      if (prefs) setNotifPrefs(prefs);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, [apiCall, hasPermission]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveOrgProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingOrg(true);
    try {
      const parsedTarget = orgFleetSizeTarget.trim()
        ? Number.parseInt(orgFleetSizeTarget.trim(), 10)
        : null;
      await apiCall<OrganizationSummary>('/organizations/current', {
        method: 'PATCH',
        body: {
          name: orgName.trim(),
          timezone: orgTimezone.trim(),
          currency: orgCurrency.trim().toUpperCase(),
          distanceUnit: orgDistanceUnit,
          contactEmail: orgContactEmail.trim() || null,
          contactPhone: orgContactPhone.trim() || null,
          countryCode: orgCountryCode.trim().toUpperCase() || null,
          fleetSizeTarget: Number.isFinite(parsedTarget) ? parsedTarget : null,
        },
      });
      setNotice('Organization profile & locale preferences updated.');
      await refreshSession();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update organization profile.');
    } finally {
      setSavingOrg(false);
    }
  };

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

  const handleRevokeSession = async (target: UserSessionView) => {
    setError(null);
    setNotice(null);
    try {
      await apiCall<{ revoked: boolean }>(`/auth/sessions/${target.id}`, { method: 'DELETE' });
      if (target.isCurrent) {
        await refreshSession();
        return;
      }
      setNotice('Session revoked.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to revoke session.');
    }
  };

  const handleLogoutAll = async () => {
    setError(null);
    setNotice(null);
    try {
      const result = await apiCall<{ revokedCount: number }>('/auth/logout-all', { method: 'POST' });
      setNotice(`Signed out from ${result.revokedCount} active session(s).`);
      await refreshSession();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign out all devices.');
    }
  };

  const handleSaveNotifPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingPrefs(true);
    try {
      const updated = await apiCall<NotificationPreferencesState>('/notifications/preferences', {
        method: 'PUT',
        body: notifPrefs,
      });
      setNotifPrefs(updated);
      setNotice('Notification preferences saved.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save notification preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const canManageOrg = hasPermission(PermissionCode.ORG_MANAGE);
  if (loading) return <LoadingState label="Loading settings & security..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings & Security"
        description="Organization configuration, subscription entitlements, multi-factor authentication, and audit trail."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {orgName ? (
        <Panel
          title="Organization Profile & Fleet Defaults"
          subtitle="Tenant-isolated operational settings used across dispatches, fuel reports, and timestamps."
        >
          <form onSubmit={handleSaveOrgProfile} className="grid gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="org-name" className="mb-1 block text-xs font-medium text-slate-700">
                Organization Name
              </label>
              <input
                id="org-name"
                required
                disabled={!canManageOrg}
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>
            <div>
              <label htmlFor="org-timezone" className="mb-1 block text-xs font-medium text-slate-700">
                Timezone (IANA)
              </label>
              <input
                id="org-timezone"
                required
                disabled={!canManageOrg}
                value={orgTimezone}
                onChange={(e) => setOrgTimezone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                placeholder="Asia/Kolkata"
              />
            </div>
            <div>
              <label htmlFor="org-currency" className="mb-1 block text-xs font-medium text-slate-700">
                Currency (ISO)
              </label>
              <input
                id="org-currency"
                required
                minLength={3}
                maxLength={8}
                disabled={!canManageOrg}
                value={orgCurrency}
                onChange={(e) => setOrgCurrency(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                placeholder="USD"
              />
            </div>
            <div>
              <label htmlFor="org-distance-unit" className="mb-1 block text-xs font-medium text-slate-700">
                Distance Unit
              </label>
              <select
                id="org-distance-unit"
                disabled={!canManageOrg}
                value={orgDistanceUnit}
                onChange={(e) => setOrgDistanceUnit(e.target.value as 'KM' | 'MI')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              >
                <option value="KM">Kilometers (KM)</option>
                <option value="MI">Miles (MI)</option>
              </select>
            </div>
            <div>
              <label htmlFor="org-contact-email" className="mb-1 block text-xs font-medium text-slate-700">
                Operations Email
              </label>
              <input
                id="org-contact-email"
                type="email"
                disabled={!canManageOrg}
                value={orgContactEmail}
                onChange={(e) => setOrgContactEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>
            <div>
              <label htmlFor="org-contact-phone" className="mb-1 block text-xs font-medium text-slate-700">
                Operations Phone
              </label>
              <input
                id="org-contact-phone"
                disabled={!canManageOrg}
                value={orgContactPhone}
                onChange={(e) => setOrgContactPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>
            <div>
              <label htmlFor="org-country" className="mb-1 block text-xs font-medium text-slate-700">
                Country Code
              </label>
              <input
                id="org-country"
                maxLength={8}
                disabled={!canManageOrg}
                value={orgCountryCode}
                onChange={(e) => setOrgCountryCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                placeholder="IN / US"
              />
            </div>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="org-fleet-target" className="mb-1 block text-xs font-medium text-slate-700">
                  Target Fleet Size
                </label>
                <input
                  id="org-fleet-target"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={!canManageOrg}
                  value={orgFleetSizeTarget}
                  onChange={(e) => setOrgFleetSizeTarget(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                />
              </div>
              {canManageOrg ? (
                <Button type="submit" disabled={savingOrg}>
                  {savingOrg ? 'Saving...' : 'Save Organization Profile'}
                </Button>
              ) : null}
            </div>
          </form>
        </Panel>
      ) : null}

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

      <Panel
        title="Notification Channel Preferences"
        subtitle="Control alert channels and minimum severity threshold for your account in this organization."
      >
        <form onSubmit={handleSaveNotifPrefs} className="grid gap-3 sm:grid-cols-5 sm:items-end">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={notifPrefs.inAppEnabled}
              onChange={(e) => setNotifPrefs((prev) => ({ ...prev, inAppEnabled: e.target.checked }))}
            />
            In-App
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={notifPrefs.emailEnabled}
              onChange={(e) => setNotifPrefs((prev) => ({ ...prev, emailEnabled: e.target.checked }))}
            />
            Email
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={notifPrefs.pushEnabled}
              onChange={(e) => setNotifPrefs((prev) => ({ ...prev, pushEnabled: e.target.checked }))}
            />
            Push
          </label>
          <div>
            <label htmlFor="notif-min-priority" className="mb-1 block text-xs font-medium text-slate-700">
              Minimum Priority
            </label>
            <select
              id="notif-min-priority"
              value={notifPrefs.minPriority}
              onChange={(e) =>
                setNotifPrefs((prev) => ({ ...prev, minPriority: e.target.value as AlertPriority }))
              }
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
            >
              {Object.values(AlertPriority).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" disabled={savingPrefs}>
            {savingPrefs ? 'Saving...' : 'Save Preferences'}
          </Button>
        </form>
      </Panel>

      <Panel
        title={`Active Sessions (${sessions.length})`}
        subtitle="Manage signed-in devices across your account and revoke compromised sessions."
        rightAction={
          <Button variant="secondary" onClick={() => void handleLogoutAll()}>
            Sign Out All Devices
          </Button>
        }
      >
        {sessions.length === 0 ? (
          <p className="text-sm text-slate-500">No active sessions reported.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className="font-semibold text-slate-900">
                    {s.organizationName}{' '}
                    {s.isCurrent ? <StatusBadge label="CURRENT" tone="info" /> : null}
                  </p>
                  <p className="text-slate-500">
                    IP: {s.ipAddress ?? 'Unknown'} | Agent: {s.userAgent?.slice(0, 60) ?? 'Unknown'} | Expires:{' '}
                    {new Date(s.expiresAt).toLocaleString()}
                  </p>
                </div>
                <Button variant="secondary" onClick={() => void handleRevokeSession(s)}>
                  {s.isCurrent ? 'Sign Out' : 'Revoke'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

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
