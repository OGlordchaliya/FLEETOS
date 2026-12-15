import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionCode, ReportType, type ReportResponse } from '@fleetos/shared-types';
import ReportsPage from '../src/app/reports/page';

const harness = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(),
  refreshSession: vi.fn(),
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: {
      accessToken: 'expired-jwt',
      activeOrganization: { id: '11111111-1111-4111-8111-111111111111', name: 'Org One' },
    },
    hasPermission: harness.hasPermission,
    apiCall: harness.apiCall,
    refreshSession: harness.refreshSession,
  }),
}));

const REPORT_FIXTURE: ReportResponse = {
  reportType: ReportType.FLEET_UTILIZATION,
  title: 'Fleet Utilization Report',
  generatedAt: '2026-12-15T12:00:00.000Z',
  dateRange: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-15T23:59:59.999Z' },
  columns: ['registrationNumber', 'vehicleName'],
  rows: [{ registrationNumber: 'MH-12-001', vehicleName: 'Truck 1' }],
  summary: { vehicleCount: 1 },
  containsSimulatedData: false,
  containsEstimatedData: false,
};

describe('ReportsPage Date Range & CSV Export Auth Refresh', () => {
  const fetchMock = vi.fn();
  const createObjectUrlMock = vi.fn(() => 'blob:fleetos-report');
  const revokeObjectUrlMock = vi.fn();

  beforeEach(() => {
    harness.hasPermission.mockImplementation((perm: PermissionCode) => perm === PermissionCode.REPORTS_EXPORT);
    harness.apiCall.mockResolvedValue(REPORT_FIXTURE);
    harness.refreshSession.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: createObjectUrlMock,
      revokeObjectURL: revokeObjectUrlMock,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('uses inclusive UTC end-of-day for the "to" filter date', async () => {
    render(<ReportsPage />);
    await screen.findByText('Fleet Utilization Report');

    const dateInputs = Array.from(document.querySelectorAll('input[type="date"]'));
    fireEvent.change(dateInputs[0]!, { target: { value: '2026-12-01' } });
    fireEvent.change(dateInputs[1]!, { target: { value: '2026-12-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));

    await waitFor(() => {
      const lastCall = harness.apiCall.mock.calls.at(-1)?.[0] as string;
      expect(lastCall).toContain('from=2026-12-01T00%3A00%3A00.000Z');
      expect(lastCall).toContain('to=2026-12-15T23%3A59%3A59.999Z');
    });
  });

  it('retries CSV export once via /auth/refresh on 401 and surfaces backend error messages on failure', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Expired' }), { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'AUTHENTICATED', accessToken: 'fresh-jwt' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Report date range cannot exceed 366 days.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    render(<ReportsPage />);
    await screen.findByText('Fleet Utilization Report');

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    await screen.findByText('Report date range cannot exceed 366 days.');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
    expect((fetchMock.mock.calls[2]?.[1] as { headers?: Record<string, string> })?.headers?.Authorization).toBe(
      'Bearer fresh-jwt',
    );
    expect(harness.refreshSession).toHaveBeenCalledTimes(1);
  });
});
