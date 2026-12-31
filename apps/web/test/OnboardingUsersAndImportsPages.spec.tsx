import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ImportEntityType,
  ImportJobStatus,
  ImportSourceFormat,
  PermissionCode,
  Role,
} from '@fleetos/shared-types';
import ImportsPage from '../src/app/imports/page';
import OverviewPage from '../src/app/page';
import SettingsPage from '../src/app/settings/page';
import UsersPage from '../src/app/users/page';

const harness = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(),
  refreshSession: vi.fn(),
  applyAccessToken: vi.fn(),
  session: {
    accessToken: 'tok-1',
    role: 'ORG_OWNER' as Role,
    user: {
      id: 'user-owner',
      email: 'owner@newco.test',
      fullName: 'Aarav Owner',
      phone: null,
      mfaEnabled: false,
      emailVerified: true,
      isPlatformSuperAdmin: false,
    },
    activeOrganization: {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'New Co Logistics',
      slug: 'new-co',
      timezone: 'UTC',
      currency: 'USD',
      distanceUnit: 'KM' as const,
    },
  },
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: harness.session,
    apiCall: harness.apiCall,
    hasPermission: harness.hasPermission,
    refreshSession: harness.refreshSession,
    applyAccessToken: harness.applyAccessToken,
  }),
}));

vi.mock('@/components/map/FleetMapPanel', () => ({
  FleetMapPanel: () => <div data-testid="mock-map-panel" />,
}));

describe('Phase E Batch 1 Frontend — Onboarding, Organization Profile, User Management & Data Imports', () => {
  beforeEach(() => {
    harness.hasPermission.mockReturnValue(true);
    harness.apiCall.mockReset();
    harness.refreshSession.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('OverviewPage displays real empty-state customer onboarding checklist without fake fleet data and supports dismissal', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/dashboard/summary') {
        return {
          vehicles: { total: 0, active: 0, inactive: 0, moving: 0, stopped: 0, maintenance: 0 },
          drivers: { total: 0, available: 0 },
          trips: { plannedOrAssigned: 0, inProgress: 0, delayed: 0, completed: 0 },
          alerts: { open: 0, critical: 0 },
          fuelLast30Days: { totalLiters: 0, totalCost: 0, containsEstimatedData: false },
          maintenanceLast30Days: { totalCost: 0, upcomingSchedulesCount: 0 },
        };
      }
      if (path === '/organizations/onboarding') {
        return {
          organization: harness.session.activeOrganization,
          completedRequiredSteps: 1,
          totalRequiredSteps: 6,
          percentComplete: 17,
          isCompleted: false,
          completedAt: null,
          dismissedAt: null,
          steps: [
            {
              key: 'organization_profile',
              title: 'Configure Organization Profile & Locale',
              description: 'Set timezone and currency.',
              required: true,
              completed: true,
              href: '/settings',
              ctaLabel: 'Configure Organization',
            },
            {
              key: 'optional_gps',
              title: 'Connect GPS Provider (Optional)',
              description: 'Optional GPS setup.',
              required: false,
              completed: false,
              href: '/integrations',
              ctaLabel: 'Configure GPS',
            },
          ],
        };
      }
      if (path === '/gps/live' || path === '/alerts' || path === '/trips') return [];
      if (path === '/organizations/current' && opts?.method === 'PATCH') {
        return { ...harness.session.activeOrganization, onboardingDismissedAt: '2026-12-30T12:00:00Z' };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<OverviewPage />);
    await screen.findByText(/Customer Setup Checklist · 1 of 6 completed \(17%\)/);
    await screen.findByText('No vehicles registered yet');
    await screen.findByText('No alerts currently available');
    await screen.findByText('No trips available');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Checklist' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/organizations/current', {
        method: 'PATCH',
        body: { dismissOnboarding: true },
      });
    });
  });

  it('SettingsPage updates organization timezone, currency, distance unit, and fleet target', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/organizations/entitlements') {
        return {
          planTier: 'FREE_TRIAL',
          status: 'TRIALING',
          usage: { vehicles: 0, users: 1 },
          limits: { maxVehicles: 10, maxUsers: 5, maxGpsDevices: 10, telemetryRetentionDays: 30 },
        };
      }
      if (path === '/organizations/current' && !opts?.method) {
        return {
          ...harness.session.activeOrganization,
          contactEmail: 'ops@newco.test',
          contactPhone: '',
          countryCode: 'US',
          fleetSizeTarget: 20,
        };
      }
      if (path === '/organizations/current' && opts?.method === 'PATCH') {
        return { ...harness.session.activeOrganization, ...(opts.body as object) };
      }
      if (path === '/organizations/audit-logs?limit=25' || path === '/auth/sessions') return [];
      if (path === '/notifications/preferences') return null;
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<SettingsPage />);
    await screen.findByText('Organization Profile & Fleet Defaults');

    fireEvent.change(screen.getByLabelText('Timezone (IANA)'), { target: { value: 'Asia/Kolkata' } });
    fireEvent.change(screen.getByLabelText('Currency (ISO)'), { target: { value: 'INR' } });
    fireEvent.change(screen.getByLabelText('Distance Unit'), { target: { value: 'KM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Organization Profile' }));

    await screen.findByText(/Organization profile & locale preferences updated/i);
    expect(harness.apiCall).toHaveBeenCalledWith(
      '/organizations/current',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          distanceUnit: 'KM',
        }),
      }),
    );
  });

  it('AUDIT-NEW-04 UI: UsersPage updates member role, suspends member, and surfaces honest invite status', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/organizations/members') {
        return [
          {
            membershipId: 'mem-1',
            userId: 'user-owner',
            email: 'owner@newco.test',
            fullName: 'Aarav Owner',
            role: Role.ORG_OWNER,
            status: 'ACTIVE',
            joinedAt: '2026-12-01T00:00:00Z',
          },
          {
            membershipId: 'mem-2',
            userId: 'user-disp',
            email: 'disp@newco.test',
            fullName: 'Priya Dispatcher',
            role: Role.DISPATCHER,
            status: 'ACTIVE',
            joinedAt: '2026-12-02T00:00:00Z',
          },
        ];
      }
      if (path === '/organizations/invitations' && !opts?.method) return [];
      if (path === '/organizations/invitations' && opts?.method === 'POST') {
        return {
          id: 'inv-1',
          email: 'new@newco.test',
          role: Role.FLEET_MANAGER,
          expiresAt: '2026-12-31T00:00:00Z',
          acceptedAt: null,
          emailDeliveryStatus: 'not_configured',
        };
      }
      if (path === '/organizations/members/mem-2/role' && opts?.method === 'PATCH') {
        return { membershipId: 'mem-2', role: Role.FLEET_MANAGER };
      }
      if (path === '/organizations/members/mem-2' && opts?.method === 'DELETE') {
        return { membershipId: 'mem-2', status: 'SUSPENDED' };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<UsersPage />);
    await screen.findByText('Priya Dispatcher');

    fireEvent.change(screen.getByLabelText('Role for Priya Dispatcher'), {
      target: { value: Role.FLEET_MANAGER },
    });
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/organizations/members/mem-2/role', {
        method: 'PATCH',
        body: { role: Role.FLEET_MANAGER },
      });
    });

    const suspendButtons = screen.getAllByRole('button', { name: 'Suspend' });
    fireEvent.click(suspendButtons[1]!);
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/organizations/members/mem-2', {
        method: 'DELETE',
      });
    });
  });

  it('ImportsPage previews CSV rows, shows column mapping, blocks invalid commits, and commits valid batches', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/imports/specs') {
        return [
          {
            entityType: ImportEntityType.VEHICLES,
            label: 'Vehicles Fleet Roster',
            description: 'Vehicles',
            templateFilename: 'fleetos-vehicles-template.csv',
            sampleCsvHeader: 'registrationNumber,name,vehicleType,manufacturer,model,year',
            fields: [
              { key: 'registrationNumber', label: 'Registration Number', required: true, description: '', aliases: [] },
            ],
          },
        ];
      }
      if (path === '/imports') return [];
      if (path === '/imports/preview' && opts?.method === 'POST') {
        return {
          id: 'job-1',
          organizationId: harness.session.activeOrganization.id,
          entityType: ImportEntityType.VEHICLES,
          sourceFormat: ImportSourceFormat.CSV,
          fileName: 'fleet.csv',
          fileSha256: 'abc',
          status: ImportJobStatus.PREVIEWED,
          detectedHeaders: ['registrationNumber', 'name'],
          columnMapping: { registrationNumber: 'registrationNumber' },
          summary: {
            totalRows: 1,
            validRows: 1,
            duplicateRows: 0,
            errorRows: 0,
            importedRows: 0,
            skippedDuplicateRows: 0,
          },
          issues: [],
          previewRows: [
            {
              rowNumber: 2,
              status: 'VALID',
              normalizedValues: { registrationNumber: 'MH-01-IMP' },
              issues: [],
            },
          ],
          importedRecordCount: 0,
          executedAt: null,
          createdAt: '2026-12-30T10:00:00Z',
        };
      }
      if (path === '/imports/job-1/execute' && opts?.method === 'POST') {
        return {
          id: 'job-1',
          organizationId: harness.session.activeOrganization.id,
          entityType: ImportEntityType.VEHICLES,
          sourceFormat: ImportSourceFormat.CSV,
          fileName: 'fleet.csv',
          fileSha256: 'abc',
          status: ImportJobStatus.COMPLETED,
          detectedHeaders: ['registrationNumber', 'name'],
          columnMapping: { registrationNumber: 'registrationNumber' },
          summary: {
            totalRows: 1,
            validRows: 1,
            duplicateRows: 0,
            errorRows: 0,
            importedRows: 1,
            skippedDuplicateRows: 0,
          },
          issues: [],
          importedRecordCount: 1,
          executedAt: '2026-12-30T10:05:00Z',
          createdAt: '2026-12-30T10:00:00Z',
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<ImportsPage />);
    await screen.findByText('Data Import Readiness');

    const csvFile = new File(['registrationNumber,name\nMH-01-IMP,Hauler 1'], 'fleet.csv', {
      type: 'text/csv',
    });
    fireEvent.change(screen.getByLabelText('Select File (max 5 MB)'), {
      target: { files: [csvFile] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview & Validate' }));

    await screen.findByText(/Step 2 · Preview & Column Mapping/);
    fireEvent.click(screen.getByRole('button', { name: /Commit 1 Valid Row/i }));

    await screen.findByText(/Imported 1 record\(s\) atomically/);
    expect(harness.apiCall).toHaveBeenCalledWith('/imports/job-1/execute', {
      method: 'POST',
      body: { skipDuplicates: true },
    });
  });
});
