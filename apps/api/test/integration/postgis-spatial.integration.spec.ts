import { NotFoundException } from '@nestjs/common';
import {
  OrganizationStatus,
  PrismaClient,
  RoleCode,
  TelemetryDataSource,
  TripStatus,
  UserStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  GeofenceEventType,
  GeofenceShapeType,
  GeofenceZoneType,
  PermissionCode,
  Role,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { SpatialQueryService } from '../../src/gps/spatial-query.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

function buildAppUrl(): string {
  const base = process.env.APP_DATABASE_URL?.trim();
  if (!base) {
    throw new Error('APP_DATABASE_URL must be set when RUN_DB_INTEGRATION_TESTS=true');
  }
  return base;
}

describeDb('PostgreSQL 16 + PostGIS 3.4 Spatial Queries, GiST Indexes, Route Playback & Geofencing', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let spatialQueryService: SpatialQueryService;
  let geofencesService: GeofencesService;

  // Disjoint UUID namespace from tenant-rls.integration.spec.ts so Vitest file workers run safely in parallel
  const orgAId = '9a000000-0000-4000-8000-000000000001';
  const orgBId = '9b000000-0000-4000-8000-000000000002';
  const userAId = '9c000000-0000-4000-8000-000000000001';
  const userBId = '9c000000-0000-4000-8000-000000000002';

  const vehAInId = '9d000000-0000-4000-8000-000000000001';
  const vehAFarId = '9d000000-0000-4000-8000-000000000002';
  const vehAArchId = '9d000000-0000-4000-8000-000000000003';
  const vehBOverlapId = '9d000000-0000-4000-8000-000000000004';

  const drvAId = '9e000000-0000-4000-8000-000000000001';
  const tripAId = '9f000000-0000-4000-8000-000000000001';
  const cfgAId = '91000000-0000-4000-8000-000000000001';
  const cfgBId = '91000000-0000-4000-8000-000000000002';
  const devA1Id = '92000000-0000-4000-8000-000000000001';
  const devA2Id = '92000000-0000-4000-8000-000000000002';
  const devA3Id = '92000000-0000-4000-8000-000000000003';
  const devB1Id = '92000000-0000-4000-8000-000000000004';

  const authA: AuthContext = {
    userId: userAId,
    sessionId: '93000000-0000-4000-8000-000000000001',
    email: 'postgis-a@fleetos.local',
    organizationId: orgAId,
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  };

  async function cleanupTestData() {
    await adminPrisma.organization.deleteMany({
      where: { id: { in: [orgAId, orgBId] } },
    });
    await adminPrisma.user.deleteMany({
      where: { id: { in: [userAId, userBId] } },
    });
  }

  beforeAll(async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    if (!adminUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL must be set when RUN_DB_INTEGRATION_TESTS=true');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    await adminPrisma.$connect();

    const appUrl = buildAppUrl();
    const authUrl = process.env.AUTH_DATABASE_URL?.trim() || appUrl;
    appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } }, authUrl);
    await appPrisma.$connect();

    spatialQueryService = new SpatialQueryService(appPrisma);
    geofencesService = new GeofencesService(
      appPrisma,
      { createOrDeduplicate: vi.fn().mockResolvedValue({ id: 'alert-mock', deduplicated: false }) } as unknown as AlertsService,
      new AuditService(appPrisma),
    );

    await cleanupTestData();

    const ownerRole = await adminPrisma.role.upsert({
      where: { code: RoleCode.ORG_OWNER },
      update: {},
      create: {
        code: RoleCode.ORG_OWNER,
        name: 'Organization Owner',
        description: 'Organization Owner role',
        isSystem: true,
      },
    });

    let provider = await adminPrisma.gpsProvider.findUnique({ where: { code: 'GENERIC_WEBHOOK' } });
    if (!provider) {
      provider = await adminPrisma.gpsProvider.create({
        data: { code: 'GENERIC_WEBHOOK', name: 'Generic Webhook', integrationMode: 'GENERIC_WEBHOOK' },
      });
    }

    await adminPrisma.user.createMany({
      data: [
        {
          id: userAId,
          email: 'postgis-a@fleetos.local',
          passwordHash: 'hash',
          fullName: 'GIS Admin A',
          status: UserStatus.ACTIVE,
        },
        {
          id: userBId,
          email: 'postgis-b@fleetos.local',
          passwordHash: 'hash',
          fullName: 'GIS Admin B',
          status: UserStatus.ACTIVE,
        },
      ],
    });

    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'PostGIS Org A', slug: 'postgis-org-a', status: OrganizationStatus.ACTIVE },
        { id: orgBId, name: 'PostGIS Org B', slug: 'postgis-org-b', status: OrganizationStatus.ACTIVE },
      ],
    });

    await adminPrisma.organizationMembership.createMany({
      data: [
        { organizationId: orgAId, userId: userAId, roleId: ownerRole.id },
        { organizationId: orgBId, userId: userBId, roleId: ownerRole.id },
      ],
    });

    await adminPrisma.vehicle.createMany({
      data: [
        {
          id: vehAInId,
          organizationId: orgAId,
          registrationNumber: 'PGIS-A-IN',
          name: 'Mumbai Depot Truck',
          vehicleType: 'HEAVY_TRUCK',
          manufacturer: 'Tata',
          model: 'Prima',
          year: 2025,
          status: VehicleStatus.ACTIVE,
        },
        {
          id: vehAFarId,
          organizationId: orgAId,
          registrationNumber: 'PGIS-A-FAR',
          name: 'Pune Long Haul',
          vehicleType: 'TRAILER',
          manufacturer: 'Ashok',
          model: 'Captain',
          year: 2025,
          status: VehicleStatus.ACTIVE,
        },
        {
          id: vehAArchId,
          organizationId: orgAId,
          registrationNumber: 'PGIS-A-ARCH',
          name: 'Decommissioned Van',
          vehicleType: 'VAN',
          manufacturer: 'Force',
          model: 'Traveller',
          year: 2022,
          status: VehicleStatus.ARCHIVED,
          archivedAt: new Date('2026-12-01T00:00:00Z'),
        },
        {
          id: vehBOverlapId,
          organizationId: orgBId,
          registrationNumber: 'PGIS-B-OVERLAP',
          name: 'Tenant B Overlapping Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'BharatBenz',
          model: '3523',
          year: 2025,
          status: VehicleStatus.ACTIVE,
        },
      ],
    });

    await adminPrisma.driver.create({
      data: {
        id: drvAId,
        organizationId: orgAId,
        employeeId: 'DRV-GIS-01',
        fullName: 'Meera Deshmukh',
        licenceNumber: 'MH12-GIS-999',
      },
    });

    await adminPrisma.vehicleAssignment.create({
      data: {
        organizationId: orgAId,
        vehicleId: vehAInId,
        driverId: drvAId,
        isActive: true,
      },
    });

    await adminPrisma.trip.create({
      data: {
        id: tripAId,
        organizationId: orgAId,
        vehicleId: vehAInId,
        driverId: drvAId,
        status: TripStatus.IN_PROGRESS,
        origin: 'JNPT Terminal',
        destination: 'Thane Logistics Park',
        plannedDeparture: new Date('2026-12-07T08:00:00Z'),
        expectedArrival: new Date('2026-12-07T14:00:00Z'),
      },
    });

    await adminPrisma.integrationConfig.createMany({
      data: [
        { id: cfgAId, organizationId: orgAId, providerId: provider.id, name: 'GIS Webhook A', credentialsEncrypted: 'cipher-a' },
        { id: cfgBId, organizationId: orgBId, providerId: provider.id, name: 'GIS Webhook B', credentialsEncrypted: 'cipher-b' },
      ],
    });

    await adminPrisma.gpsDevice.createMany({
      data: [
        { id: devA1Id, organizationId: orgAId, integrationConfigId: cfgAId, vehicleId: vehAInId, deviceIdentifier: 'PGIS-DEV-A1' },
        { id: devA2Id, organizationId: orgAId, integrationConfigId: cfgAId, vehicleId: vehAFarId, deviceIdentifier: 'PGIS-DEV-A2' },
        { id: devA3Id, organizationId: orgAId, integrationConfigId: cfgAId, vehicleId: vehAArchId, deviceIdentifier: 'PGIS-DEV-A3' },
        { id: devB1Id, organizationId: orgBId, integrationConfigId: cfgBId, vehicleId: vehBOverlapId, deviceIdentifier: 'PGIS-DEV-B1' },
      ],
    });

    const now = new Date();
    // Triggers auto-sync PostGIS geom columns on INSERT cleanly!
    await adminPrisma.vehicleLocation.createMany({
      data: [
        // Mumbai South-Central (19.0760, 72.8777)
        {
          organizationId: orgAId,
          vehicleId: vehAInId,
          deviceId: devA1Id,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 42,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: now,
        },
        // Pune (18.5204, 73.8567) — outside Mumbai viewport & radius
        {
          organizationId: orgAId,
          vehicleId: vehAFarId,
          deviceId: devA2Id,
          latitude: 18.5204,
          longitude: 73.8567,
          speedKmh: 65,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: now,
        },
        // Archived vehicle inside Mumbai — MUST be excluded
        {
          organizationId: orgAId,
          vehicleId: vehAArchId,
          deviceId: devA3Id,
          latitude: 19.0762,
          longitude: 72.8779,
          speedKmh: 0,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: now,
        },
        // Tenant B overlapping vehicle inside exact same Mumbai coordinates — MUST remain isolated by RLS!
        {
          organizationId: orgBId,
          vehicleId: vehBOverlapId,
          deviceId: devB1Id,
          latitude: 19.0761,
          longitude: 72.8778,
          speedKmh: 50,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: now,
        },
      ],
    });

    // Chronological corridor telemetry events for Tenant A historical playback + PostGIS ST_Length distance
    await adminPrisma.telemetryEvent.createMany({
      data: [
        {
          organizationId: orgAId,
          vehicleId: vehAInId,
          deviceId: devA1Id,
          latitude: 19.06,
          longitude: 72.86,
          speedKmh: 35,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: new Date('2026-12-07T08:10:00Z'),
        },
        {
          organizationId: orgAId,
          vehicleId: vehAInId,
          deviceId: devA1Id,
          latitude: 19.07,
          longitude: 72.87,
          speedKmh: 48,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: new Date('2026-12-07T08:20:00Z'),
        },
        {
          organizationId: orgAId,
          vehicleId: vehAInId,
          deviceId: devA1Id,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 42,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          recordedAt: new Date('2026-12-07T08:30:00Z'),
        },
      ],
    });
  });

  afterAll(async () => {
    await cleanupTestData();
    await appPrisma.$disconnect();
    await adminPrisma.$disconnect();
  });

  it('provisions PostGIS extension, SRID 4326 spatial columns, auto-sync triggers, and all 5 GiST spatial indexes', async () => {
    const ext = await adminPrisma.$queryRaw<Array<{ extname: string }>>`
      SELECT extname FROM pg_extension WHERE extname = 'postgis'
    `;
    expect(ext.map((e) => e.extname)).toEqual(['postgis']);

    const geomCols = await adminPrisma.$queryRaw<Array<{ f_table_name: string; f_geometry_column: string; srid: number }>>`
      SELECT f_table_name, f_geometry_column, srid
      FROM geometry_columns
      WHERE f_table_schema = 'public'
        AND f_table_name IN ('vehicle_locations', 'telemetry_events', 'geofences')
      ORDER BY f_table_name, f_geometry_column
    `;
    expect(geomCols).toEqual([
      { f_table_name: 'geofences', f_geometry_column: 'boundary_geom', srid: 4326 },
      { f_table_name: 'geofences', f_geometry_column: 'center_geom', srid: 4326 },
      { f_table_name: 'telemetry_events', f_geometry_column: 'geom', srid: 4326 },
      { f_table_name: 'vehicle_locations', f_geometry_column: 'geom', srid: 4326 },
    ]);

    const gistIndexes = await adminPrisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'vehicle_locations_geom_gist_idx',
          'vehicle_locations_geog_gist_idx',
          'telemetry_events_geom_gist_idx',
          'geofences_boundary_geom_gist_idx',
          'geofences_center_geom_gist_idx'
        )
    `;
    expect(gistIndexes).toHaveLength(5);
    for (const idx of gistIndexes) {
      expect(idx.indexdef.toLowerCase()).toContain('using gist');
    }

    // Verify single-source trigger sync: reading exact ST_Y/ST_X & SRID 4326 on Tenant A vehicle_locations
    const syncedPoint = await adminPrisma.$queryRaw<Array<{ srid: number; lat: number; lng: number }>>`
      SELECT
        public.ST_SRID("geom") AS srid,
        public.ST_Y("geom") AS lat,
        public.ST_X("geom") AS lng
      FROM "public"."vehicle_locations"
      WHERE "vehicle_id" = ${vehAInId}::uuid
    `;
    expect(syncedPoint[0]).toEqual({ srid: 4326, lat: 19.076, lng: 72.8777 });
  });

  it('enforces tenant isolation across PostGIS viewport, geodesic radius, and paginated route playback queries as fleetos_app', async () => {
    const inViewport = await spatialQueryService.findVehiclesInViewport(authA, {
      west: 72.8,
      south: 19.0,
      east: 72.95,
      north: 19.15,
      limit: 50,
    });

    // Must return ONLY Tenant A's active in-bounds vehicle (excluding far vehicle, archived vehicle, AND Tenant B overlap!)
    expect(inViewport).toHaveLength(1);
    const v = inViewport[0]!;
    expect(v.vehicleId).toBe(vehAInId);
    expect(v.vehicleType).toBe('HEAVY_TRUCK');
    expect(v.assignedDriverName).toBe('Meera Deshmukh');
    expect(v.activeTrip).toEqual({
      id: tripAId,
      status: 'IN_PROGRESS',
      origin: 'JNPT Terminal',
      destination: 'Thane Logistics Park',
    });

    // Geodesic proximity query within 2 km of (19.078, 72.880)
    const nearby = await spatialQueryService.findVehiclesNearby(authA, {
      lat: 19.078,
      lng: 72.88,
      radiusMeters: 2000,
      limit: 20,
    });
    expect(nearby).toHaveLength(1);
    expect(nearby[0]!.vehicle.vehicleId).toBe(vehAInId);
    expect(nearby[0]!.distanceMeters).toBeGreaterThan(200);
    expect(nearby[0]!.distanceMeters).toBeLessThan(600);

    // Chronological route playback + cursor pagination + PostGIS geodesic distance
    const page1 = await spatialQueryService.getVehiclePlayback(authA, vehAInId, {
      from: '2026-12-07T08:00:00Z',
      to: '2026-12-07T09:00:00Z',
      limit: 2,
    });
    expect(page1.points).toHaveLength(2);
    expect(page1.nextCursor).toBe('2026-12-07T08:20:00.000Z');
    expect(page1.summary.distanceMeters).toBeGreaterThan(1200);
    expect(page1.summary.containsSimulated).toBe(false);

    const page2 = await spatialQueryService.getVehiclePlayback(authA, vehAInId, {
      from: '2026-12-07T08:00:00Z',
      to: '2026-12-07T09:00:00Z',
      cursorRecordedAt: page1.nextCursor!,
      limit: 2,
    });
    expect(page2.points).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(page2.points[0]!.recordedAt).toBe('2026-12-07T08:30:00.000Z');

    // Cross-tenant vehicle playback MUST fail cleanly with NotFoundException under RLS
    await expect(
      spatialQueryService.getVehiclePlayback(authA, vehBOverlapId, {}),
    ).rejects.toThrow(NotFoundException);
  });

  it('validates PostGIS polygon/circle geofence storage, spatial vehicle classification, update triggers, and ENTER/EXIT state transitions', async () => {
    const polyGf = await geofencesService.create(authA, {
      name: 'Mumbai Polygon Depot',
      zoneType: GeofenceZoneType.DEPOT,
      shapeType: GeofenceShapeType.POLYGON,
      polygonPoints: [
        { lat: 19.06, lng: 72.86 },
        { lat: 19.06, lng: 72.9 },
        { lat: 19.095, lng: 72.9 },
        { lat: 19.095, lng: 72.86 },
      ],
    });

    // Confirm PostgreSQL trigger built a valid 4326 Polygon
    const geomCheck = await adminPrisma.$queryRaw<Array<{ geom_type: string; valid: boolean; srid: number }>>`
      SELECT
        public.GeometryType("boundary_geom") AS geom_type,
        public.ST_IsValid("boundary_geom") AS valid,
        public.ST_SRID("boundary_geom") AS srid
      FROM "public"."geofences"
      WHERE "id" = ${polyGf.id}::uuid
    `;
    expect(geomCheck[0]).toEqual({ geom_type: 'POLYGON', valid: true, srid: 4326 });

    // Spatial classification shows vehAInId inside and vehAFarId outside (zero Tenant B leakage!)
    const classified = await spatialQueryService.findVehiclesByGeofence(authA, polyGf.id);
    expect(classified.insideVehicleIds).toEqual([vehAInId]);
    expect(classified.outsideVehicleIds).toEqual([vehAFarId]);

    await geofencesService.assignVehicles(authA, polyGf.id, { vehicleIds: [vehAInId] });

    // 1. Inside ping -> emits ENTER
    const enterEvents = await geofencesService.evaluateTelemetryPoint(
      orgAId,
      vehAInId,
      { lat: 19.076, lng: 72.8777 },
      new Date('2026-12-07T10:00:00Z'),
    );
    expect(enterEvents).toEqual([GeofenceEventType.ENTER]);

    // 2. Repeated inside ping -> anti-flap suppresses duplicate ENTER
    const repeatEvents = await geofencesService.evaluateTelemetryPoint(
      orgAId,
      vehAInId,
      { lat: 19.078, lng: 72.879 },
      new Date('2026-12-07T10:01:00Z'),
    );
    expect(repeatEvents).toEqual([]);

    // 3. Outside ping -> emits EXIT
    const exitEvents = await geofencesService.evaluateTelemetryPoint(
      orgAId,
      vehAInId,
      { lat: 19.25, lng: 73.1 },
      new Date('2026-12-07T10:02:00Z'),
    );
    expect(exitEvents).toEqual([GeofenceEventType.EXIT]);

    // 4. Edit geofence boundary via update -> switches cleanly to Pune circle enclosing vehAFarId instead!
    await geofencesService.update(authA, polyGf.id, {
      shapeType: GeofenceShapeType.CIRCLE,
      centerLat: 18.5204,
      centerLng: 73.8567,
      radiusMeters: 1000,
    });
    const afterShift = await spatialQueryService.findVehiclesByGeofence(authA, polyGf.id);
    expect(afterShift.insideVehicleIds).toEqual([vehAFarId]);
    expect(afterShift.outsideVehicleIds).toEqual([vehAInId]);

    const recordedEvents = await adminPrisma.geofenceEvent.findMany({
      where: { geofenceId: polyGf.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(recordedEvents.map((e) => e.eventType)).toEqual(['ENTER', 'EXIT']);
  });
});
