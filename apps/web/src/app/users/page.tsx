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
  emailDeliveryStatus?: 'sent' | 'not_configured' | 'failed';
}

const TENANT_ASSIGNABLE_ROLES = Object.values(Role).filter(
  (r) => r !== Role.PLATFORM_SUPER_ADMIN,
);

export default function UsersPage() {
  const { apiCall, hasPermission, session } = useAuth();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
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
      const created = await apiCall<InvitationRow>('/organizations/invitations', {
        method: 'POST',
        body: { email, role },
      });
      setEmail('');
      const deliveryNote =
        created.emailDeliveryStatus === 'sent'
          ? 'Invitation email sent.'
          : created.emailDeliveryStatus === 'failed'
            ? 'Invitation created, but SMTP email delivery failed.'
            : 'Invitation created inside subscription quota (SMTP relay not configured in this environment).';
      setNotice(deliveryNote);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create invitation.');
    }
  };

  const handleRoleChange = async (member: MemberRow, nextRole: Role) => {
    if (nextRole === member.role) return;
    setError(null);
    setNotice(null);
    setBusyId(member.membershipId);
    try {
      await apiCall<MemberRow>(`/organizations/members/${member.membershipId}/role`, {
        method: 'PATCH',
        body: { role: nextRole },
      });
      setNotice(`Updated ${member.fullName}'s role to ${nextRole}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update member role.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSuspend = async (member: MemberRow) => {
    setError(null);
    setNotice(null);
    setBusyId(member.membershipId);
    try {
      await apiCall<{ membershipId: string; status: string }>(
        `/organizations/members/${member.membershipId}`,
        { method: 'DELETE' },
      );
      setNotice(`Suspended ${member.fullName}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to suspend member.');
    } finally {
      setBusyId(null);
    }
  };

  const canManage = hasPermission(PermissionCode.USERS_MANAGE);
  if (loading) return <LoadingState label="Loading organization members..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & Permissions"
        description="Manage organization members, RBAC role assignments, suspensions, and tenant-scoped invitations."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canManage ? (
        <Panel title="Invite User">
          <form onSubmit={handleInvite} className="grid gap-3 sm:grid-cols-3">
            <input
              type="email"
              required
              placeholder="colleague@company.com"
              aria-label="Invite Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Invite Role"
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {TENANT_ASSIGNABLE_ROLES.map((r) => (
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
        <Panel title={`Organization Members (${members.length})`}>
          {members.length === 0 ? (
            <EmptyState title="No members" description="Invite team members above." />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {members.map((m) => (
                <li
                  key={m.membershipId}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div>
                    <p className="font-semibold text-slate-900">
                      {m.fullName}{' '}
                      {session?.user.id === m.userId ? (
                        <span className="text-xs font-normal text-stone-500">(You)</span>
                      ) : null}
                    </p>
                    <p className="text-xs text-slate-500">{m.email}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge label={m.status} />
                    {canManage && m.status !== 'SUSPENDED' ? (
                      <>
                        <select
                          aria-label={`Role for ${m.fullName}`}
                          value={m.role}
                          disabled={busyId === m.membershipId}
                          onChange={(e) => void handleRoleChange(m, e.target.value as Role)}
                          className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                        >
                          {TENANT_ASSIGNABLE_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="danger"
                          disabled={busyId === m.membershipId}
                          onClick={() => void handleSuspend(m)}
                        >
                          Suspend
                        </Button>
                      </>
                    ) : (
                      <StatusBadge label={m.role} tone="info" />
                    )}
                  </div>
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
