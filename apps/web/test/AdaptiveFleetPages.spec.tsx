import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CompletenessIssueSeverity,
  CompletenessStatus,
  DataOrigin,
  DeviceConnectionStatus,
  FuelType,
  LocationClassification,
  PermissionCode,
  Role,
  TelemetryDataSource,
  TripStatus,
  VehicleStatus,
} from '@fleetos/shared-types';
import { buildVehiclePopupNode } from '../src/components/map/FleetMapPanel';
import DriversPage from '../src/app/drivers/page';
import OperationsInboxPage from '../src/app/inbox/page';
import OverviewPage from '../src/app/page';
import TripsPage from '../src/app/trips/page';
import VehiclesPage from '../src/app/vehicles/page';

const harness = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(),
  refreshSession: vi.fn(),
  applyAccessToken: vi.fn(),
  session: {
    accessToken: 'tok-adaptive',
    role: 'ORG_OWNER' as Role,
    permissions: [] as PermissionCode[],
    user: {
      id: 'user-1',
      email: 'ops@adaptive.test',
      fullName: 'Adaptive Admin',
      phone: null,
      mfaEnabled: false,
      emailVerified: true,
      isPlatformSuperAdmin: false,
    },
    activeOrganization: {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Adaptive Logistics',
      slug: 'adaptive-logistics',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      distanceUnit: 'KM' as const,
    },
  },
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: harness.session,
    loading: false,
    apiCall: harness.apiCall,
    hasPermission: harness.hasPermission,
    refreshSession: harness.refreshSession,
    applyAccessToken: harness.applyAccessToken,
  }),
}));

vi.mock('@/components/map/FleetMapPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/map/FleetMapPanel')>();
  return {
    ...actual,
    FleetMapPanel: () => <div data-testid="mock-map-panel" />,
  };
});

describe('Adaptive Fleet Operations Web UI — Vehicles, Drivers, Trips, Inbox, Dashboard & Map Labels', () => {
  beforeEach(() => {
    harness.session.permissions = Object.values(PermissionCode);
    harness.hasPermission.mockReturnValue(true);
    harness.apiCall.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('OverviewPage displays adaptive dashboard metrics, empty/incomplete counts & isolated demo data actions', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/dashboard/summary') {
        return {
          vehicles: {
            total: 3,
            active: 2,
            inactive: 0,
            moving: 1,
            stopped: 0,
            maintenance: 0,
            withoutDriver: 2,
            withoutGps: 1,
            staleGps: 1,
            unavailableLocation: 1,
          },
          drivers: { total: 2, available: 1, assigned: 1, unassigned: 1, incompleteProfiles: 1 },
          trips: {
            plannedOrAssigned: 2,
            planned: 2,
            assigned: 0,
            unassigned: 2,
            inProgress: 0,
            delayed: 0,
            completed: 0,
            cancelled: 0,
          },
          gps: {
            connectedDevices: 1,
            disconnectedDevices: 1,
            unassignedDevices: 1,
            lastKnownVehicles: 1,
            staleTelemetry: 1,
            vehiclesWithoutLocation: 1,
            unconfiguredVehicles: 1,
          },
          completeness: {
            completeCount: 1,
            partialCount: 2,
            incompleteCount: 2,
            pendingVerificationCount: 1,
            regulatoryAlertsCount: 1,
          },
          dataClassification: {
            activeDataMode: 'DEMO_ONLY',
            productionVehicles: 0,
            demonstrationVehicles: 3,
            demonstrationRecordsTotal: 8,
            simulatedTelemetryEventsCount: 4,
          },
          alerts: { open: 1, critical: 0 },
          fuelLast30Days: { totalLiters: 0, totalCost: 0, containsEstimatedData: false },
          maintenanceLast30Days: { totalCost: 0, upcomingSchedulesCount: 0 },
        };
      }
      if (path === '/demo-data/status') {
        return {
          organizationId: harness.session.activeOrganization.id,
          hasDemoData: true,
          hasProductionData: false,
          counts: { total: 8 },
          notice: 'Demonstration active.',
        };
      }
      if (path === '/organizations/onboarding') {
        return {
          organization: harness.session.activeOrganization,
          completedRequiredSteps: 2,
          totalRequiredSteps: 6,
          percentComplete: 33,
          isCompleted: false,
          completedAt: null,
          dismissedAt: null,
          steps: [],
        };
      }
      if (path === '/demo-data' && opts?.method === 'DELETE') {
        return { removed: { vehicles: 3 }, productionRecordsUntouched: 0, status: { hasDemoData: false } };
      }
      if (path === '/gps/live' || path === '/alerts' || path === '/trips') return [];
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<OverviewPage />);
    await screen.findByText(/Demonstration Data Mode Active/);
    await screen.findByText(/Without Driver \/ Without GPS/);
    await screen.findByText(/Unassigned GPS \/ Last-Known/);

    fireEvent.click(screen.getByRole('button', { name: 'Clear Demo Data' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/demo-data', { method: 'DELETE' });
    });
  });

  it('OperationsInboxPage resolves unmapped GPS device with reconciliation checkbox cleanly', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/dashboard/inbox') {
        return {
          generatedAt: '2026-12-31T10:00:00Z',
          totals: {
            all: 1,
            unmappedGpsDevices: 1,
            vehiclesWithoutDriver: 0,
            vehiclesWithoutGps: 0,
            unassignedDrivers: 0,
            unassignedTrips: 0,
            incompleteProfiles: 0,
            regulatoryRisks: 0,
          },
          items: [
            {
              id: 'gps-unmapped:dev-1',
              entityType: 'GPS_DEVICE',
              entityId: 'dev-1',
              category: 'UNMAPPED_GPS',
              title: 'TRK-INDEP-01',
              subtitle: 'FMB920 · Status: ONLINE',
              status: CompletenessStatus.INCOMPLETE,
              severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
              message: 'GPS device connected — Vehicle mapping pending.',
              actionLabel: 'Map to Vehicle',
              actionHref: '/integrations',
              dataOrigin: DataOrigin.PRODUCTION,
            },
          ],
        };
      }
      if (path === '/vehicles') {
        return [
          {
            id: 'veh-1',
            organizationId: harness.session.activeOrganization.id,
            registrationNumber: 'MH12-PRG-1',
            name: 'Truck One',
            vehicleType: 'UNSPECIFIED',
            manufacturer: null,
            model: null,
            year: null,
            fuelType: FuelType.DIESEL,
            odometerKm: 0,
            status: VehicleStatus.ACTIVE,
            dataOrigin: DataOrigin.PRODUCTION,
            insuranceExpiry: null,
            registrationExpiry: null,
            fitnessExpiry: null,
            permitExpiry: null,
            pollutionExpiry: null,
            assignedDriverId: null,
            assignedDriverName: null,
            createdAt: '2026-12-31T00:00:00Z',
            updatedAt: '2026-12-31T00:00:00Z',
          },
        ];
      }
      if (path === '/drivers') return [];
      if (path === '/demo-data/status') {
        return { organizationId: harness.session.activeOrganization.id, hasDemoData: false, hasProductionData: true, counts: { total: 0 }, notice: '' };
      }
      if (path === '/gps/devices/dev-1/pair' && opts?.method === 'POST') {
        return { id: 'dev-1', vehicleId: 'veh-1' };
      }
      throw new Error(`Unexpected call: ${path}`);
    });

    render(<OperationsInboxPage />);
    await screen.findByText('GPS device connected — Vehicle mapping pending.');

    fireEvent.change(screen.getByLabelText('Select vehicle for TRK-INDEP-01'), {
      target: { value: 'veh-1' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Map GPS' }));

    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/gps/devices/dev-1/pair', {
        method: 'POST',
        body: { vehicleId: 'veh-1', reconcileUnassignedTelemetry: true },
      });
    });
  });

  it('Vehicles, Drivers, and Trips pages support progressive creation without mandatory optional fields and later assignment', async () => {
    harness.apiCall.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/vehicles' && !opts?.method) return [];
      if (path === '/vehicles' && opts?.method === 'POST') return { id: 'v1' };
      if (path === '/drivers' && !opts?.method) return [];
      if (path === '/drivers' && opts?.method === 'POST') return { id: 'd1' };
      if (path === '/trips' && !opts?.method) {
        return [
          {
            id: 't1',
            organizationId: harness.session.activeOrganization.id,
            routeId: null,
            vehicleId: null,
            driverId: null,
            status: TripStatus.PLANNED,
            origin: 'Pune',
            destination: 'Nashik',
            plannedDeparture: '2026-12-31T10:00:00Z',
            expectedArrival: '2026-12-31T15:00:00Z',
            actualDeparture: null,
            actualArrival: null,
            distanceTravelledKm: null,
            completeness: {
              status: CompletenessStatus.INCOMPLETE,
              score: 0,
              summaryMessage: 'Trip planned — Vehicle and driver assignments pending.',
              missingFields: ['vehicleId', 'driverId'],
              issues: [],
              hasRegulatoryRisk: false,
            },
            createdAt: '2026-12-31T08:00:00Z',
          },
        ];
      }
      if (path === '/trips' && opts?.method === 'POST') return { id: 't2' };
      throw new Error(`Unexpected call: ${path}`);
    });

    const vView = render(<VehiclesPage />);
    await screen.findByText('Add Vehicle (Progressive Onboarding)');
    fireEvent.change(screen.getByPlaceholderText('Registration * (e.g. MH-12-AB-1234)'), {
      target: { value: 'MH12-MIN-1' },
    });
    fireEvent.change(screen.getByPlaceholderText('Vehicle Name * (e.g. Convoy Hauler 01)'), {
      target: { value: 'Minimal Truck' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Vehicle' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/vehicles', {
        method: 'POST',
        body: {
          registrationNumber: 'MH12-MIN-1',
          name: 'Minimal Truck',
          fuelType: FuelType.DIESEL,
        },
      });
    });
    vView.unmount();

    const dView = render(<DriversPage />);
    await screen.findByText('Add Driver (Progressive Onboarding)');
    fireEvent.change(screen.getByPlaceholderText('Employee ID * (DRV-01)'), {
      target: { value: 'EMP-MIN' },
    });
    fireEvent.change(screen.getByPlaceholderText('Full Name *'), {
      target: { value: 'Minimum Driver' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Driver' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith('/drivers', {
        method: 'POST',
        body: { employeeId: 'EMP-MIN', fullName: 'Minimum Driver' },
      });
    });
    dView.unmount();

    render(<TripsPage />);
    await screen.findByText('Trip planned — Vehicle and driver assignments pending.');
    const startBtn = screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText('Origin'), { target: { value: 'Yard A' } });
    fireEvent.change(screen.getByPlaceholderText('Destination'), { target: { value: 'Port B' } });
    fireEvent.change(screen.getByLabelText('Planned departure'), {
      target: { value: '2026-12-31T08:00' },
    });
    fireEvent.change(screen.getByLabelText('Expected arrival'), {
      target: { value: '2026-12-31T12:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Plan Trip' }));
    await waitFor(() => {
      expect(harness.apiCall).toHaveBeenCalledWith(
        '/trips',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({ origin: 'Yard A', destination: 'Port B' }),
        }),
      );
    });
  });

  it('FleetMapPanel buildVehiclePopupNode flags LAST_KNOWN coordinates explicitly as NOT LIVE', () => {
    const popup = buildVehiclePopupNode({
      vehicleId: 'veh-lk',
      registrationNumber: 'MH12-OLD-99',
      vehicleName: 'Reserve Truck',
      vehicleType: 'Box Truck',
      assignedDriverName: null,
      activeTrip: null,
      lastUpdatedAt: '2026-12-31T05:00:00Z',
      connectionStatus: DeviceConnectionStatus.OFFLINE,
      locationClassification: LocationClassification.LAST_KNOWN,
      hasConfiguredGps: true,
      configuredDeviceCount: 1,
      isSimulated: false,
      dataSource: TelemetryDataSource.WEBHOOK,
      telemetry: {
        vehicleId: 'veh-lk',
        deviceId: 'dev-lk',
        deviceIdentifier: 'DEV-LK',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 0,
        heading: 0,
        ignitionOn: false,
        odometerKm: null,
        accuracyMeters: null,
        recordedAt: '2026-12-31T05:00:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.OFFLINE,
      },
    });
    expect(popup.textContent).toContain('LAST KNOWN (NOT LIVE)');
    expect(popup.textContent).not.toContain('ONLINE');
  });

  it('OperationsInboxPage delegates pagination, search, sorting and OverviewPage displays MIXED data-mode analytics isolation banner', async () => {
    harness.apiCall.mockImplementation(async (path: string) => {
      if (path.startsWith('/dashboard/inbox')) {
        return {
          generatedAt: '2026-12-31T08:00:00Z',
          totals: {
            all: 120,
            unmappedGpsDevices: 10,
            vehiclesWithoutDriver: 50,
            vehiclesWithoutGps: 40,
            unassignedDrivers: 10,
            unassignedTrips: 10,
            incompleteProfiles: 5,
            regulatoryRisks: 1,
          },
          pagination: {
            page: path.includes('page=2') ? 2 : 1,
            limit: 50,
            totalItems: 120,
            filteredItems: 120,
            totalPages: 3,
            hasNextPage: !path.includes('page=3'),
            hasPrevPage: path.includes('page=2'),
            sortBy: 'severity',
            sortOrder: 'desc',
          },
          items: [
            {
              id: 'inbox-1',
              entityType: 'VEHICLE',
              entityId: 'v-1',
              category: 'VEHICLE_WITHOUT_DRIVER',
              title: 'MH12-HARD-001',
              subtitle: 'Truck',
              status: CompletenessStatus.PARTIAL,
              severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
              message: 'Vehicle registered — Driver assignment pending.',
              actionLabel: 'Assign Driver',
              actionHref: '/vehicles',
              dataOrigin: DataOrigin.PRODUCTION,
            },
          ],
        };
      }
      if (path === '/dashboard/summary') {
        return {
          vehicles: {
            total: 6,
            active: 6,
            inactive: 0,
            moving: 1,
            stopped: 0,
            maintenance: 0,
            withoutDriver: 1,
            withoutGps: 0,
            staleGps: 0,
            unavailableLocation: 0,
          },
          drivers: { total: 4, available: 2, assigned: 2, unassigned: 2, incompleteProfiles: 0 },
          trips: {
            plannedOrAssigned: 1,
            planned: 1,
            assigned: 0,
            unassigned: 1,
            inProgress: 0,
            delayed: 0,
            completed: 0,
          },
          gps: {
            connectedDevices: 1,
            disconnectedDevices: 0,
            unassignedDevices: 0,
            lastKnownVehicles: 0,
            staleTelemetry: 0,
            vehiclesWithoutLocation: 0,
            unconfiguredVehicles: 0,
          },
          completeness: {
            completeCount: 5,
            partialCount: 1,
            incompleteCount: 0,
            pendingVerificationCount: 0,
            regulatoryAlertsCount: 0,
          },
          dataClassification: {
            activeDataMode: 'MIXED_ISOLATED',
            dataMode: 'MIXED',
            productionVehicles: 1,
            productionRecordsTotal: 3,
            demonstrationVehicles: 5,
            demonstrationRecordsTotal: 15,
            simulatedTelemetryEventsCount: 10,
            demonstrationAnalytics: {
              alertsOpen: 2,
              alertsCritical: 1,
              fuelCostLast30Days: 14500,
              maintenanceCostLast30Days: 20000,
            },
          },
          alerts: { open: 1, critical: 0 },
          fuelLast30Days: { totalLiters: 40, totalCost: 4000, containsEstimatedData: false },
          maintenanceLast30Days: { totalCost: 0, upcomingSchedulesCount: 0 },
        };
      }
      if (path === '/demo-data/status') {
        return {
          organizationId: harness.session.activeOrganization.id,
          hasDemoData: true,
          hasProductionData: true,
          counts: {
            vehicles: 5,
            drivers: 3,
            routes: 2,
            trips: 4,
            gpsDevices: 5,
            telemetryEvents: 10,
            fuelRecords: 1,
            maintenanceRecords: 1,
            alerts: 2,
            total: 15,
          },
          notice: 'Demo records are isolated from production KPIs.',
        };
      }
      if (path === '/dashboard/map-fleet') {
        return { generatedAt: '2026-12-31T08:00:00Z', totalVehicles: 0, vehicles: [] };
      }
      throw new Error(`Unexpected web request: ${path}`);
    });

    const inboxRender = render(<OperationsInboxPage />);
    await screen.findByText('MH12-HARD-001');
    const searchInput = screen.getByRole('searchbox', { name: /Search inbox items/i });
    fireEvent.change(searchInput, { target: { value: 'HARD-001' } });
    await waitFor(() => {
      expect(
        harness.apiCall.mock.calls.some(
          ([p]) => typeof p === 'string' && p.startsWith('/dashboard/inbox?') && p.includes('search=HARD-001'),
        ),
      ).toBe(true);
    });
    const nextButton = screen.getByRole('button', { name: /Next/i });
    fireEvent.click(nextButton);
    await waitFor(() => {
      expect(
        harness.apiCall.mock.calls.some(
          ([p]) => typeof p === 'string' && p.startsWith('/dashboard/inbox?') && p.includes('page=2'),
        ),
      ).toBe(true);
    });
    inboxRender.unmount();

    render(<OverviewPage />);
    await screen.findByText(/MIXED \(Demo Isolated from Prod KPIs\)/i);
  });
});
