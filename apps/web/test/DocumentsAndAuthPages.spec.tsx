import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AlertPriority,
  DocumentEntityType,
  DocumentScanStatus,
  PermissionCode,
  type DocumentView,
} from '@fleetos/shared-types';
import AdminPage from '../src/app/admin/page';
import DocumentsPage from '../src/app/documents/page';
import ResetPasswordPage from '../src/app/reset-password/page';
import SettingsPage from '../src/app/settings/page';
import VerifyEmailPage from '../src/app/verify-email/page';

const harness = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(),
  refreshSession: vi.fn(),
  apiRequest: vi.fn(),
  session: {
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'owner@acme.test',
      fullName: 'Owner User',
      phone: null,
      mfaEnabled: false,
      emailVerified: true,
      isPlatformSuperAdmin: false,
    },
    activeOrganization: {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Acme Fleet',
    },
  },
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: harness.session,
    apiCall: harness.apiCall,
    hasPermission: harness.hasPermission,
    refreshSession: harness.refreshSession,
  }),
}));

vi.mock('@/lib/api-client', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/api-client')>('../src/lib/api-client');
  return {
    ...actual,
    apiRequest: harness.apiRequest,
  };
});

describe('Wave 3 Frontend Regression Suite (Documents, Settings, Auth Pages, Admin)', () => {
  beforeEach(() => {
    harness.session = {
      ...harness.session,
      user: { ...harness.session.user, isPlatformSuperAdmin: false },
    };
    harness.hasPermission.mockReturnValue(true);
    harness.apiCall.mockReset();
    harness.apiRequest.mockReset();
    harness.refreshSession.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('DocumentsPage gates downloads strictly on downloadAllowed/CLEAN scan status', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const docs: DocumentView[] = [
      {
        id: 'doc-quarantined',
        organizationId: 'org-1',
        entityType: DocumentEntityType.VEHICLE,
        entityId: 'veh-1',
        title: 'Pending Insurance PDF',
        category: 'INSURANCE',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        scanStatus: DocumentScanStatus.QUARANTINED,
        downloadAllowed: false,
        expiresAt: null,
        createdAt: '2026-12-16T00:00:00.000Z',
      },
      {
        id: 'doc-clean',
        organizationId: 'org-1',
        entityType: DocumentEntityType.VEHICLE,
        entityId: 'veh-1',
        title: 'Verified Permit PDF',
        category: 'PERMIT',
        mimeType: 'application/pdf',
        sizeBytes: 4096,
        scanStatus: DocumentScanStatus.CLEAN,
        downloadAllowed: true,
        expiresAt: null,
        createdAt: '2026-12-16T00:00:00.000Z',
      },
    ];

    harness.apiCall.mockImplementation(async (path: string) => {
      if (path === '/documents') return docs;
      if (path === '/vehicles') return [];
      if (path === '/documents/doc-clean/download-url') {
        return { url: 'https://s3.example.test/signed-clean.pdf', expiresAt: '2026-12-16T01:00:00.000Z' };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<DocumentsPage />);
    await screen.findByText('Pending Insurance PDF');
    expect(screen.getByText(DocumentScanStatus.QUARANTINED)).toBeTruthy();
    expect(screen.getByText(DocumentScanStatus.CLEAN)).toBeTruthy();

    const downloadButtons = screen.getAllByRole('button', { name: 'Download' }) as HTMLButtonElement[];
    expect(downloadButtons).toHaveLength(2);
    expect(downloadButtons[0]!.disabled).toBe(true);
    expect(downloadButtons[1]!.disabled).toBe(false);

    fireEvent.click(downloadButtons[1]!);
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/documents/doc-clean/download-url');
      expect(openSpy).toHaveBeenCalledWith(
        'https://s3.example.test/signed-clean.pdf',
        '_blank',
        'noopener,noreferrer',
      );
    });
  });

  it('AUDIT-NEW-16: DocumentsPage supports selecting DRIVER & ORGANIZATION entity types instead of hardcoding VEHICLE', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
      if (path === '/documents') return [];
      if (path === '/vehicles') {
        return [{ id: 'veh-1', registrationNumber: 'MH-01', name: 'Truck 1' }];
      }
      if (path === '/drivers') {
        return [{ id: 'drv-1', employeeId: 'EMP-01', fullName: 'Rohan Sharma' }];
      }
      if (path === '/documents/upload' && opts?.method === 'POST') {
        return {
          id: 'doc-drv-1',
          organizationId: harness.session.activeOrganization.id,
          entityType: opts.body?.['entityType'],
          entityId: opts.body?.['entityId'],
          title: opts.body?.['title'],
          category: opts.body?.['category'],
          mimeType: 'application/pdf',
          sizeBytes: 12,
          scanStatus: DocumentScanStatus.QUARANTINED,
          downloadAllowed: false,
          expiresAt: null,
          createdAt: '2026-12-30T00:00:00.000Z',
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<DocumentsPage />);
    await screen.findByText('Upload Compliance Document');

    const typeSelect = screen.getByLabelText('Entity Type') as HTMLSelectElement;
    expect(typeSelect.value).toBe(DocumentEntityType.VEHICLE);

    fireEvent.change(typeSelect, { target: { value: DocumentEntityType.DRIVER } });
    await screen.findByText('EMP-01 — Rohan Sharma');

    const recordSelect = screen.getByLabelText('Associated Record') as HTMLSelectElement;
    expect(recordSelect.value).toBe('');
    fireEvent.change(recordSelect, { target: { value: 'drv-1' } });
    fireEvent.change(screen.getByLabelText('Document Title'), { target: { value: 'Heavy Licence PDF' } });

    const pdfFile = new File(['%PDF-1.7\nhello'], 'licence.pdf', { type: 'application/pdf' });
    const fileInput = screen.getByLabelText('Select File') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    fireEvent.submit(fileInput.closest('form')!);

    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith(
        '/documents/upload',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            entityType: DocumentEntityType.DRIVER,
            entityId: 'drv-1',
            title: 'Heavy Licence PDF',
          }),
        }),
      );
    });

    // Switching to ORGANIZATION auto-binds active organization UUID cleanly
    fireEvent.change(typeSelect, { target: { value: DocumentEntityType.ORGANIZATION } });
    expect((screen.getByLabelText('Associated Record') as HTMLSelectElement).value).toBe(
      harness.session.activeOrganization.id,
    );
  });

  it('SettingsPage updates notification preferences and manages active sessions', async () => {
    harness.hasPermission.mockImplementation((p: PermissionCode) => p !== PermissionCode.AUDIT_READ);
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/organizations/entitlements') {
        return {
          planTier: 'FREE_TRIAL',
          status: 'TRIAL',
          usage: { vehicles: 2, users: 1 },
          limits: { maxVehicles: 10, maxUsers: 5, maxGpsDevices: 10, telemetryRetentionDays: 30 },
        };
      }
      if (path === '/auth/sessions') {
        return [
          {
            id: 'sess-current',
            activeOrganizationId: 'org-1',
            organizationName: 'Acme Fleet',
            ipAddress: '127.0.0.1',
            userAgent: 'Edge',
            createdAt: '2026-12-16T08:00:00.000Z',
            expiresAt: '2026-12-23T08:00:00.000Z',
            isCurrent: true,
          },
          {
            id: 'sess-other',
            activeOrganizationId: 'org-1',
            organizationName: 'Acme Fleet',
            ipAddress: '10.0.0.2',
            userAgent: 'Mobile',
            createdAt: '2026-12-16T07:00:00.000Z',
            expiresAt: '2026-12-23T07:00:00.000Z',
            isCurrent: false,
          },
        ];
      }
      if (path === '/notifications/preferences' && !opts?.method) {
        return {
          inAppEnabled: true,
          emailEnabled: true,
          pushEnabled: false,
          minPriority: AlertPriority.MEDIUM,
        };
      }
      if (path === '/notifications/preferences' && opts?.method === 'PUT') {
        return opts.body;
      }
      if (path === '/auth/sessions/sess-other' && opts?.method === 'DELETE') {
        return { revoked: true };
      }
      if (path === '/auth/logout-all' && opts?.method === 'POST') {
        return { revokedCount: 2 };
      }
      throw new Error(`Unexpected call: ${path} ${opts?.method ?? 'GET'}`);
    });

    render(<SettingsPage />);
    await screen.findByText('Notification Channel Preferences');

    fireEvent.click(screen.getByLabelText('Push'));
    fireEvent.change(screen.getByLabelText('Minimum Priority'), {
      target: { value: AlertPriority.HIGH },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Preferences' }));

    await screen.findByText('Notification preferences saved.');
    expect(harness.apiCall).toHaveBeenCalledWith('/notifications/preferences', {
      method: 'PUT',
      body: {
        inAppEnabled: true,
        emailEnabled: true,
        pushEnabled: true,
        minPriority: AlertPriority.HIGH,
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/auth/sessions/sess-other', { method: 'DELETE' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign Out All Devices' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/auth/logout-all', { method: 'POST' });
      expect(harness.refreshSession).toHaveBeenCalled();
    });
  });

  it('ResetPasswordPage submits request and confirm flows with masked inputs', async () => {
    harness.apiRequest
      .mockResolvedValueOnce({ accepted: true })
      .mockResolvedValueOnce({ reset: true });

    render(<ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('Work Email'), { target: { value: 'ops@acme.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request Reset Token' }));

    await screen.findByText(/single-use password reset token has been generated/i);
    expect(harness.apiRequest).toHaveBeenCalledWith('/auth/password-reset/request', {
      method: 'POST',
      body: { email: 'ops@acme.test' },
    });

    const tokenInput = screen.getByLabelText('Single-Use Reset Token') as HTMLInputElement;
    const pwdInput = screen.getByLabelText('New Password (min 12 characters)') as HTMLInputElement;
    expect(tokenInput.type).toBe('password');
    expect(pwdInput.type).toBe('password');

    fireEvent.change(tokenInput, { target: { value: 't'.repeat(32) } });
    fireEvent.change(pwdInput, { target: { value: 'NewStrongPass#2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

    await screen.findByText(/Password reset complete/i);
    expect(harness.apiRequest).toHaveBeenCalledWith('/auth/password-reset/confirm', {
      method: 'POST',
      body: { token: 't'.repeat(32), newPassword: 'NewStrongPass#2026' },
    });
    expect(tokenInput.value).toBe('');
    expect(pwdInput.value).toBe('');
  });

  it('VerifyEmailPage submits masked token to /auth/email/verify/confirm', async () => {
    harness.apiRequest.mockResolvedValueOnce({ verified: true });

    render(<VerifyEmailPage />);
    const tokenInput = screen.getByLabelText('Verification Token') as HTMLInputElement;
    expect(tokenInput.type).toBe('password');

    fireEvent.change(tokenInput, { target: { value: 'v'.repeat(32) } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Email Verification' }));

    await screen.findByText(/Email address verified successfully/i);
    expect(harness.apiRequest).toHaveBeenCalledWith('/auth/email/verify/confirm', {
      method: 'POST',
      body: { token: 'v'.repeat(32) },
    });
    expect(tokenInput.value).toBe('');
  });

  it('AdminPage blocks non-super-admins with zero API calls and lists tenants for super-admins', async () => {
    const { rerender } = render(<AdminPage />);
    await screen.findByText(/Platform Super Admin privilege is required/i);
    expect(harness.apiCall).not.toHaveBeenCalled();

    harness.session = {
      ...harness.session,
      user: { ...harness.session.user, isPlatformSuperAdmin: true },
    };
    harness.apiCall.mockResolvedValueOnce([
      {
        id: 'org-1',
        name: 'Acme Fleet',
        slug: 'acme-fleet',
        status: 'ACTIVE',
        timezone: 'UTC',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]);

    rerender(<AdminPage />);
    await screen.findByText('Acme Fleet');
    expect(harness.apiCall).toHaveBeenCalledWith('/admin/organizations');
    expect(screen.getByText('Organizations (1)')).toBeTruthy();
  });
});
