'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { PermissionCode, Role } from '@fleetos/shared-types';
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

interface MemberRow {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  status: string;
  joinedAt: string;
}

interface InvitationRow {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  acceptedAt: string | null;
}

export default function UsersPage() {
  const { apiCall, hasPermission } = useAuth();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(Role.DISPATCHER);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, i] = await Promise.all([
        apiCall<MemberRow[]>('/organizations/members'),
        apiCall<InvitationRow[]>('/organizations/invitations'),
      ]);
      setMembers(m);
      setInvitations(i);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load organization users.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/organizations/invitations', {
        method: 'POST',
        body: { email, role },
      });
      setEmail('');
      setNotice('Organization invitation created within subscription user quota.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create invitation.');
    }
  };

  if (loading) return <LoadingState label="Loading organization members..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & Permissions"
        description="Manage organization members, RBAC roles, and tenant-scoped invitations."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {hasPermission(PermissionCode.USERS_MANAGE) ? (
        <Panel title="Invite User">
          <form onSubmit={handleInvite} className="grid gap-3 sm:grid-cols-3">
            <input
              type="email"
              required
              placeholder="colleague@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {Object.values(Role)
                .filter((r) => r !== Role.PLATFORM_SUPER_ADMIN)
                .map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
            </select>
            <Button type="submit">Send Invitation</Button>
          </form>
        </Panel>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title={`Active Members (${members.length})`}>
          {members.length === 0 ? (
            <EmptyState title="No members" description="Invite team members above." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {members.map((m) => (
                <li key={m.membershipId} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-semibold text-slate-900">{m.fullName}</p>
                    <p className="text-xs text-slate-500">{m.email}</p>
                  </div>
                  <StatusBadge label={m.role} tone="info" />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`Pending & Past Invitations (${invitations.length})`}>
          {invitations.length === 0 ? (
            <EmptyState title="No invitations" description="Issued invitations appear here." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {invitations.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{inv.email}</p>
                    <p className="text-xs text-slate-500">
                      Expires {new Date(inv.expiresAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <StatusBadge label={inv.role} tone="info" />
                    <StatusBadge label={inv.acceptedAt ? 'ACCEPTED' : 'PENDING'} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
