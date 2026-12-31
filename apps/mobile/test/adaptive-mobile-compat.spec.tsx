import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompletenessStatus,
  DataOrigin,
  DeviceConnectionStatus,
  FuelType,
  LocationClassification,
  PermissionCode,
  TripStatus,
  VehicleStatus,
  type TripView,
  type VehicleView,
} from '@fleetos/shared-types';

vi.mock('expo-secure-store', () => ({
  setItemAsync: vi.fn(),
  getItemAsync: vi.fn(async () => null),
  deleteItemAsync: vi.fn(),
}));

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  RefreshControl: () => null,
  Pressable: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

const authMock = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(() => true),
}));

vi.mock('../src/lib/mobile-auth-context', () => ({
  useMobileAuth: () => ({
    apiCall: authMock.apiCall,
    hasPermission: authMock.hasPermission,
  }),
}));

import MobileTripsScreen from '../app/trips';
import MobileVehiclesScreen from '../app/vehicles';

describe('Mobile Adaptive Compatibility — Progressive Null Fields & Dispatch Guards', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders progressive vehicles with nullable manufacturer/model/year/driver safely', async () => {
    const vehicles: VehicleView[] = [
      {
        id: 'veh-m-1',
        registrationNumber: 'MH12-MOB-1',
        name: 'Progressive Carrier',
        vehicleType: null,
        manufacturer: null,
        model: null,
        year: null,
        fuelType: FuelType.DIESEL,
        odometerKm: 1200,
        status: VehicleStatus.ACTIVE,
        assignedDriverId: null,
        assignedDriverName: null,
        gpsDeviceId: null,
        gpsDeviceIdentifier: null,
        gpsConnectionStatus: DeviceConnectionStatus.UNCONFIGURED,
        locationClassification: LocationClassification.NOT_CONFIGURED,
        dataOrigin: DataOrigin.PRODUCTION,
        completeness: {
          status: CompletenessStatus.PARTIAL,
          percentage: 60,
          missingOperational: [],
          missingRegulatory: [],
        },
        createdAt: '2026-12-31T00:00:00Z',
      },
    ];
    authMock.apiCall.mockResolvedValueOnce(vehicles);

    render(<MobileVehiclesScreen />);

    await waitFor(() => {
      expect(screen.getByText('MH12-MOB-1')).toBeTruthy();
      expect(screen.getByText(/Make pending/)).toBeTruthy();
      expect(screen.getByText(/Driver:\s*Unassigned/)).toBeTruthy();
    });
  });

  it('hides Start Trip button for unassigned planned trips and enables it once vehicle and driver are bound', async () => {
    const trips: TripView[] = [
      {
        id: 'trip-unassigned',
        vehicleId: null,
        driverId: null,
        routeId: null,
        origin: 'Nashik Yard',
        destination: 'Pune Hub',
        plannedDeparture: '2026-12-31T08:00:00Z',
        expectedArrival: '2026-12-31T12:00:00Z',
        actualDeparture: null,
        actualArrival: null,
        status: TripStatus.PLANNED,
        vehicleRegistration: null,
        driverName: null,
        dataOrigin: DataOrigin.PRODUCTION,
        completeness: {
          status: CompletenessStatus.INCOMPLETE,
          percentage: 40,
          missingOperational: [],
          missingRegulatory: [],
        },
      },
      {
        id: 'trip-ready',
        vehicleId: 'veh-1',
        driverId: 'drv-1',
        routeId: null,
        origin: 'Surat Depot',
        destination: 'Vapi Terminal',
        plannedDeparture: '2026-12-31T09:00:00Z',
        expectedArrival: '2026-12-31T11:30:00Z',
        actualDeparture: null,
        actualArrival: null,
        status: TripStatus.ASSIGNED,
        vehicleRegistration: 'GJ05-TR-01',
        driverName: 'Asha Menon',
        dataOrigin: DataOrigin.PRODUCTION,
        completeness: {
          status: CompletenessStatus.COMPLETE,
          percentage: 100,
          missingOperational: [],
          missingRegulatory: [],
        },
      },
    ];
    authMock.apiCall.mockResolvedValueOnce(trips);
    authMock.hasPermission.mockImplementation((perm) => perm === PermissionCode.TRIPS_WRITE);

    render(<MobileTripsScreen />);

    await waitFor(() => {
      expect(screen.getByText(/Nashik Yard/)).toBeTruthy();
      expect(screen.getByText(/Vehicle:\s*Pending/)).toBeTruthy();
      expect(screen.getByText(/Vehicle:\s*GJ05-TR-01/)).toBeTruthy();
    });

    const startButtons = screen.getAllByText('Start Trip');
    expect(startButtons).toHaveLength(1);
  });
});
