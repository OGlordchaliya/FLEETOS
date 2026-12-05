import { GeofenceEventType, GeofenceShapeType } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { isPointInsideGeofence } from '../../src/geofences/geofence-geometry';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Geofence Spatial Calculations & Anti-Flap State Machine', () => {
  it('evaluates circular and polygonal geofences accurately', () => {
    const circle = {
      shapeType: GeofenceShapeType.CIRCLE,
      centerLat: 19.076,
      centerLng: 72.8777,
      radiusMeters: 500,
      polygonPoints: null,
    };

    expect(isPointInsideGeofence({ lat: 19.0765, lng: 72.878 }, circle)).toBe(true);
    expect(isPointInsideGeofence({ lat: 19.15, lng: 72.95 }, circle)).toBe(false);

    const polygon = {
      shapeType: GeofenceShapeType.POLYGON,
      centerLat: null,
      centerLng: null,
      radiusMeters: null,
      polygonPoints: [
        { lat: 19.0, lng: 72.8 },
        { lat: 19.0, lng: 72.9 },
        { lat: 19.1, lng: 72.9 },
        { lat: 19.1, lng: 72.8 },
      ],
    };

    expect(isPointInsideGeofence({ lat: 19.05, lng: 72.85 }, polygon)).toBe(true);
    expect(isPointInsideGeofence({ lat: 19.2, lng: 72.85 }, polygon)).toBe(false);
  });

  it('emits ENTER only on outside->inside transition and skips duplicate inside pings', async () => {
    const createEvent = vi.fn().mockResolvedValue({});
    const updateAssignment = vi.fn().mockResolvedValue({});
    const createAlert = vi.fn().mockResolvedValue({ id: 'a1', deduplicated: false });

    const tx = {
      geofenceVehicle: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              geofenceId: 'gf-1',
              vehicleId: 'veh-1',
              lastInside: false,
              geofence: {
                id: 'gf-1',
                name: 'Depot',
                shapeType: 'CIRCLE',
                centerLat: 19.076,
                centerLng: 72.8777,
                radiusMeters: 500,
                polygonJson: null,
              },
            },
          ])
          .mockResolvedValueOnce([
            {
              geofenceId: 'gf-1',
              vehicleId: 'veh-1',
              lastInside: true, // already inside!
              geofence: {
                id: 'gf-1',
                name: 'Depot',
                shapeType: 'CIRCLE',
                centerLat: 19.076,
                centerLng: 72.8777,
                radiusMeters: 500,
                polygonJson: null,
              },
            },
          ]),
        update: updateAssignment,
      },
      geofenceEvent: {
        create: createEvent,
      },
    };

    const prisma = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;

    const service = new GeofencesService(
      prisma,
      { createOrDeduplicate: createAlert } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const first = await service.evaluateTelemetryPoint(
      '11111111-1111-1111-1111-111111111111',
      'veh-1',
      { lat: 19.0762, lng: 72.8778 },
      new Date('2026-12-05T10:00:00Z'),
    );
    expect(first).toEqual([GeofenceEventType.ENTER]);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(createAlert).toHaveBeenCalledTimes(1);

    const second = await service.evaluateTelemetryPoint(
      '11111111-1111-1111-1111-111111111111',
      'veh-1',
      { lat: 19.0763, lng: 72.8779 },
      new Date('2026-12-05T10:01:00Z'),
    );
    expect(second).toEqual([]);
    expect(createEvent).toHaveBeenCalledTimes(1); // no duplicate event!
  });
});
