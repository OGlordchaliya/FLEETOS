import {
  AlertPriority,
  AlertStatus,
  AlertType,
  DocumentEntityType,
  FuelDataSource,
  GeofenceEventType,
  GeofenceShapeType,
  GeofenceZoneType,
  MaintenanceStatus,
  MaintenanceType,
  NotificationChannel,
  Prisma,
  PrismaClient,
  RoleCode,
  TelemetryDataSource,
  TripStatus,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

function buildSingleConnAppUrl(): string {
  const base = process.env.APP_DATABASE_URL?.trim();
  if (!base) {
    throw new Error(
      'APP_DATABASE_URL must be explicitly set when RUN_DB_INTEGRATION_TESTS=true (provision via infra/scripts/provision-db-roles).',
    );
  }
  return base.includes('connection_limit=')
    ? base
    : `${base}${base.includes('?') ? '&' : '?'}connection_limit=1`;
}

const CORE_FLEET_TABLES = [
  'subscriptions',
  'vehicles',
  'drivers',
  'vehicle_assignments',
  'routes',
  'trips',
  'trip_events',
  'fuel_records',
  'maintenance_schedules',
  'maintenance_records',
  'documents',
  'alerts',
  'notifications',
  'gps_devices',
  'vehicle_locations',
  'telemetry_events',
  'geofences',
  'geofence_vehicles',
  'geofence_events',
  'webhook_receipts',
] as const;

const PRE_TENANT_IDENTITY_TABLES = [
  'organization_memberships',
  'user_sessions',
  'organization_invitations',
  'integration_configs',
  'audit_logs',
] as const;

const ALL_TENANT_TABLES = [...CORE_FLEET_TABLES, ...PRE_TENANT_IDENTITY_TABLES] as const;

describeDb('PostgreSQL 25-Table Fail-Closed RLS & SECURITY DEFINER Suite (fleetos_app NOBYPASSRLS)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let ownerRoleId: string;
  let webhookProviderId: string;

  const orgAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const orgBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const orgCId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc9';

  const userAId = 'cccccccc-cccc-4ccc-8ccc-aaaaaaaaaaa1';
  const userBId = 'cccccccc-cccc-4ccc-8ccc-bbbbbbbbbbb2';

  const ids = {
    subA: '10000000-0000-4000-8000-000000000001',
    subB: '10000000-0000-4000-8000-000000000002',
    memA: '11000000-0000-4000-8000-000000000001',
    memB: '11000000-0000-4000-8000-000000000002',
    sessA: '12000000-0000-4000-8000-000000000001',
    sessB: '12000000-0000-4000-8000-000000000002',
    invA: '13000000-0000-4000-8000-000000000001',
    invB: '13000000-0000-4000-8000-000000000002',
    auditA: '14000000-0000-4000-8000-000000000001',
    auditB: '14000000-0000-4000-8000-000000000002',
    vehA: '15000000-0000-4000-8000-000000000001',
    vehB: '15000000-0000-4000-8000-000000000002',
    vehB2: '15000000-0000-4000-8000-000000000003',
    drvA: '16000000-0000-4000-8000-000000000001',
    drvB: '16000000-0000-4000-8000-000000000002',
    asgA: '17000000-0000-4000-8000-000000000001',
    asgB: '17000000-0000-4000-8000-000000000002',
    routeA: '18000000-0000-4000-8000-000000000001',
    routeB: '18000000-0000-4000-8000-000000000002',
    tripA: '19000000-0000-4000-8000-000000000001',
    tripB: '19000000-0000-4000-8000-000000000002',
    tevtA: '20000000-0000-4000-8000-000000000001',
    tevtB: '20000000-0000-4000-8000-000000000002',
    fuelA: '21000000-0000-4000-8000-000000000001',
    fuelB: '21000000-0000-4000-8000-000000000002',
    mschA: '22000000-0000-4000-8000-000000000001',
    mschB: '22000000-0000-4000-8000-000000000002',
    mrecA: '23000000-0000-4000-8000-000000000001',
    mrecB: '23000000-0000-4000-8000-000000000002',
    docA: '24000000-0000-4000-8000-000000000001',
    docB: '24000000-0000-4000-8000-000000000002',
    alertA: '25000000-0000-4000-8000-000000000001',
    alertB: '25000000-0000-4000-8000-000000000002',
    notifA: '26000000-0000-4000-8000-000000000001',
    notifB: '26000000-0000-4000-8000-000000000002',
    cfgA: '27000000-0000-4000-8000-000000000001',
    cfgB: '27000000-0000-4000-8000-000000000002',
    devA: '28000000-0000-4000-8000-000000000001',
    devB: '28000000-0000-4000-8000-000000000002',
    vlocA: '29000000-0000-4000-8000-000000000001',
    vlocB: '29000000-0000-4000-8000-000000000002',
    telA: '30000000-0000-4000-8000-000000000001',
    telB: '30000000-0000-4000-8000-000000000002',
    gfA: '31000000-0000-4000-8000-000000000001',
    gfB: '31000000-0000-4000-8000-000000000002',
    gevtA: '32000000-0000-4000-8000-000000000001',
    gevtB: '32000000-0000-4000-8000-000000000002',
    wrcptA: '33000000-0000-4000-8000-000000000001',
    wrcptB: '33000000-0000-4000-8000-000000000002',
  };

  async function cleanupTestTenants(): Promise<void> {
    const orgIds = [orgAId, orgBId, orgCId];
    await adminPrisma.trip.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.vehicle.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  }

  beforeAll(async () => {
    adminPrisma = new PrismaClient();
    await adminPrisma.$connect();
    await cleanupTestTenants();

    const role = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
    ownerRoleId = role.id;
    const provider = await adminPrisma.gpsProvider.findUniqueOrThrow({
      where: { code: 'GENERIC_WEBHOOK' },
    });
    webhookProviderId = provider.id;

    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'RLS Tenant A', slug: 'rls-tenant-a' },
        { id: orgBId, name: 'RLS Tenant B', slug: 'rls-tenant-b' },
        { id: orgCId, name: 'RLS Tenant C', slug: 'rls-tenant-c' },
      ],
    });

    await adminPrisma.user.createMany({
      data: [
        {
          id: userAId,
          email: 'rls-user-a@fleetos.local',
          passwordHash: 'not-used-in-rls-test',
          fullName: 'RLS User A',
        },
        {
          id: userBId,
          email: 'rls-user-b@fleetos.local',
          passwordHash: 'not-used-in-rls-test',
          fullName: 'RLS User B',
        },
      ],
    });

    await adminPrisma.subscription.createMany({
      data: [
        { id: ids.subA, organizationId: orgAId },
        { id: ids.subB, organizationId: orgBId },
      ],
    });

    await adminPrisma.organizationMembership.createMany({
      data: [
        { id: ids.memA, organizationId: orgAId, userId: userAId, roleId: ownerRoleId },
        { id: ids.memB, organizationId: orgBId, userId: userBId, roleId: ownerRoleId },
      ],
    });

    await adminPrisma.userSession.createMany({
      data: [
        {
          id: ids.sessA,
          userId: userAId,
          activeOrganizationId: orgAId,
          refreshTokenHash: 'rls-refresh-a',
          expiresAt: new Date(Date.now() + 3600_000),
        },
        {
          id: ids.sessB,
          userId: userBId,
          activeOrganizationId: orgBId,
          refreshTokenHash: 'rls-refresh-b',
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    });

    await adminPrisma.organizationInvitation.createMany({
      data: [
        {
          id: ids.invA,
          organizationId: orgAId,
          email: 'inv-a@fleetos.local',
          roleId: ownerRoleId,
          tokenHash: 'rls-inv-a',
          expiresAt: new Date(Date.now() + 3600_000),
        },
        {
          id: ids.invB,
          organizationId: orgBId,
          email: 'inv-b@fleetos.local',
          roleId: ownerRoleId,
          tokenHash: 'rls-inv-b',
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    });

    await adminPrisma.auditLog.createMany({
      data: [
        {
          id: ids.auditA,
          organizationId: orgAId,
          actorUserId: userAId,
          action: 'TEST_A',
          resourceType: 'Vehicle',
        },
        {
          id: ids.auditB,
          organizationId: orgBId,
          actorUserId: userBId,
          action: 'TEST_B',
          resourceType: 'Vehicle',
        },
      ],
    });

    await adminPrisma.vehicle.createMany({
      data: [
        {
          id: ids.vehA,
          organizationId: orgAId,
          registrationNumber: 'RLS-A-001',
          name: 'Tenant A Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'Volvo',
          model: 'FH16',
          year: 2025,
        },
        {
          id: ids.vehB,
          organizationId: orgBId,
          registrationNumber: 'RLS-B-001',
          name: 'Tenant B Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'Scania',
          model: 'R500',
          year: 2025,
        },
        {
          id: ids.vehB2,
          organizationId: orgBId,
          registrationNumber: 'RLS-B-002',
          name: 'Tenant B Reserve Truck',
          vehicleType: 'VAN',
          manufacturer: 'Ford',
          model: 'Transit',
          year: 2025,
        },
      ],
    });

    await adminPrisma.driver.createMany({
      data: [
        {
          id: ids.drvA,
          organizationId: orgAId,
          employeeId: 'DRV-A-1',
          fullName: 'Driver A',
          licenceNumber: 'LIC-A-1',
        },
        {
          id: ids.drvB,
          organizationId: orgBId,
          employeeId: 'DRV-B-1',
          fullName: 'Driver B',
          licenceNumber: 'LIC-B-1',
        },
      ],
    });

    await adminPrisma.vehicleAssignment.createMany({
      data: [
        { id: ids.asgA, organizationId: orgAId, vehicleId: ids.vehA, driverId: ids.drvA },
        { id: ids.asgB, organizationId: orgBId, vehicleId: ids.vehB, driverId: ids.drvB },
      ],
    });

    await adminPrisma.route.createMany({
      data: [
        {
          id: ids.routeA,
          organizationId: orgAId,
          name: 'Route A',
          originLabel: 'Hub A1',
          destinationLabel: 'Hub A2',
        },
        {
          id: ids.routeB,
          organizationId: orgBId,
          name: 'Route B',
          originLabel: 'Hub B1',
          destinationLabel: 'Hub B2',
        },
      ],
    });

    const dep = new Date('2026-12-05T08:00:00Z');
    const arr = new Date('2026-12-05T12:00:00Z');
    await adminPrisma.trip.createMany({
      data: [
        {
          id: ids.tripA,
          organizationId: orgAId,
          routeId: ids.routeA,
          vehicleId: ids.vehA,
          driverId: ids.drvA,
          status: TripStatus.IN_PROGRESS,
          origin: 'Hub A1',
          destination: 'Hub A2',
          plannedDeparture: dep,
          expectedArrival: arr,
        },
        {
          id: ids.tripB,
          organizationId: orgBId,
          routeId: ids.routeB,
          vehicleId: ids.vehB,
          driverId: ids.drvB,
          status: TripStatus.IN_PROGRESS,
          origin: 'Hub B1',
          destination: 'Hub B2',
          plannedDeparture: dep,
          expectedArrival: arr,
        },
      ],
    });

    await adminPrisma.tripEvent.createMany({
      data: [
        { id: ids.tevtA, organizationId: orgAId, tripId: ids.tripA, eventType: 'DEPARTED' },
        { id: ids.tevtB, organizationId: orgBId, tripId: ids.tripB, eventType: 'DEPARTED' },
      ],
    });

    await adminPrisma.fuelRecord.createMany({
      data: [
        {
          id: ids.fuelA,
          organizationId: orgAId,
          vehicleId: ids.vehA,
          driverId: ids.drvA,
          liters: 50,
          costAmount: 75,
          odometerKm: 1000,
          dataSource: FuelDataSource.MANUAL_ENTRY,
        },
        {
          id: ids.fuelB,
          organizationId: orgBId,
          vehicleId: ids.vehB,
          driverId: ids.drvB,
          liters: 60,
          costAmount: 90,
          odometerKm: 2000,
          dataSource: FuelDataSource.MANUAL_ENTRY,
        },
      ],
    });

    await adminPrisma.maintenanceSchedule.createMany({
      data: [
        { id: ids.mschA, organizationId: orgAId, vehicleId: ids.vehA, title: 'Oil A', intervalKm: 10000 },
        { id: ids.mschB, organizationId: orgBId, vehicleId: ids.vehB, title: 'Oil B', intervalKm: 10000 },
      ],
    });

    await adminPrisma.maintenanceRecord.createMany({
      data: [
        {
          id: ids.mrecA,
          organizationId: orgAId,
          vehicleId: ids.vehA,
          scheduleId: ids.mschA,
          type: MaintenanceType.PREVENTIVE,
          status: MaintenanceStatus.COMPLETED,
          description: 'Service A',
        },
        {
          id: ids.mrecB,
          organizationId: orgBId,
          vehicleId: ids.vehB,
          scheduleId: ids.mschB,
          type: MaintenanceType.PREVENTIVE,
          status: MaintenanceStatus.COMPLETED,
          description: 'Service B',
        },
      ],
    });

    await adminPrisma.document.createMany({
      data: [
        {
          id: ids.docA,
          organizationId: orgAId,
          entityType: DocumentEntityType.VEHICLE,
          entityId: ids.vehA,
          title: 'Doc A',
          category: 'INSURANCE',
          storageKey: 'org-a/docs/doc-a.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
        },
        {
          id: ids.docB,
          organizationId: orgBId,
          entityType: DocumentEntityType.VEHICLE,
          entityId: ids.vehB,
          title: 'Doc B',
          category: 'INSURANCE',
          storageKey: 'org-b/docs/doc-b.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
        },
      ],
    });

    await adminPrisma.alert.createMany({
      data: [
        {
          id: ids.alertA,
          organizationId: orgAId,
          vehicleId: ids.vehA,
          type: AlertType.SPEED_THRESHOLD,
          priority: AlertPriority.HIGH,
          status: AlertStatus.OPEN,
          description: 'Alert A',
        },
        {
          id: ids.alertB,
          organizationId: orgBId,
          vehicleId: ids.vehB,
          type: AlertType.SPEED_THRESHOLD,
          priority: AlertPriority.HIGH,
          status: AlertStatus.OPEN,
          description: 'Alert B',
        },
      ],
    });

    await adminPrisma.notification.createMany({
      data: [
        {
          id: ids.notifA,
          organizationId: orgAId,
          userId: userAId,
          alertId: ids.alertA,
          channel: NotificationChannel.IN_APP,
          title: 'Notif A',
          body: 'Body A',
        },
        {
          id: ids.notifB,
          organizationId: orgBId,
          userId: userBId,
          alertId: ids.alertB,
          channel: NotificationChannel.IN_APP,
          title: 'Notif B',
          body: 'Body B',
        },
      ],
    });

    await adminPrisma.integrationConfig.createMany({
      data: [
        {
          id: ids.cfgA,
          organizationId: orgAId,
          providerId: webhookProviderId,
          name: 'Webhook A',
          credentialsEncrypted: 'cipher-a',
        },
        {
          id: ids.cfgB,
          organizationId: orgBId,
          providerId: webhookProviderId,
          name: 'Webhook B',
          credentialsEncrypted: 'cipher-b',
        },
      ],
    });

    await adminPrisma.gpsDevice.createMany({
      data: [
        {
          id: ids.devA,
          organizationId: orgAId,
          integrationConfigId: ids.cfgA,
          vehicleId: ids.vehA,
          deviceIdentifier: 'DEV-A-001',
        },
        {
          id: ids.devB,
          organizationId: orgBId,
          integrationConfigId: ids.cfgB,
          vehicleId: ids.vehB,
          deviceIdentifier: 'DEV-B-001',
        },
      ],
    });

    const recorded = new Date('2026-12-05T09:00:00Z');
    await adminPrisma.vehicleLocation.createMany({
      data: [
        {
          id: ids.vlocA,
          organizationId: orgAId,
          vehicleId: ids.vehA,
          deviceId: ids.devA,
          latitude: 19.076,
          longitude: 72.8777,
          dataSource: TelemetryDataSource.WEBHOOK,
          recordedAt: recorded,
        },
        {
          id: ids.vlocB,
          organizationId: orgBId,
          vehicleId: ids.vehB,
          deviceId: ids.devB,
          latitude: 28.6139,
          longitude: 77.209,
          dataSource: TelemetryDataSource.WEBHOOK,
          recordedAt: recorded,
        },
      ],
    });

    await adminPrisma.telemetryEvent.createMany({
      data: [
        {
          id: ids.telA,
          organizationId: orgAId,
          vehicleId: ids.vehA,
          deviceId: ids.devA,
          latitude: 19.076,
          longitude: 72.8777,
          dataSource: TelemetryDataSource.WEBHOOK,
          recordedAt: recorded,
        },
        {
          id: ids.telB,
          organizationId: orgBId,
          vehicleId: ids.vehB,
          deviceId: ids.devB,
          latitude: 28.6139,
          longitude: 77.209,
          dataSource: TelemetryDataSource.WEBHOOK,
          recordedAt: recorded,
        },
      ],
    });

    await adminPrisma.geofence.createMany({
      data: [
        {
          id: ids.gfA,
          organizationId: orgAId,
          name: 'Depot A',
          zoneType: GeofenceZoneType.DEPOT,
          shapeType: GeofenceShapeType.CIRCLE,
          centerLat: 19.076,
          centerLng: 72.8777,
          radiusMeters: 500,
        },
        {
          id: ids.gfB,
          organizationId: orgBId,
          name: 'Depot B',
          zoneType: GeofenceZoneType.DEPOT,
          shapeType: GeofenceShapeType.CIRCLE,
          centerLat: 28.6139,
          centerLng: 77.209,
          radiusMeters: 500,
        },
      ],
    });

    await adminPrisma.geofenceVehicle.createMany({
      data: [
        { geofenceId: ids.gfA, vehicleId: ids.vehA, organizationId: orgAId },
        { geofenceId: ids.gfB, vehicleId: ids.vehB, organizationId: orgBId },
      ],
    });

    await adminPrisma.geofenceEvent.createMany({
      data: [
        {
          id: ids.gevtA,
          organizationId: orgAId,
          geofenceId: ids.gfA,
          vehicleId: ids.vehA,
          eventType: GeofenceEventType.ENTER,
        },
        {
          id: ids.gevtB,
          organizationId: orgBId,
          geofenceId: ids.gfB,
          vehicleId: ids.vehB,
          eventType: GeofenceEventType.ENTER,
        },
      ],
    });

    await adminPrisma.webhookReceipt.createMany({
      data: [
        {
          id: ids.wrcptA,
          organizationId: orgAId,
          integrationConfigId: ids.cfgA,
          replayKey: 'replay-a-001',
          requestTimestamp: recorded,
          expiresAt: new Date(Date.now() + 3600_000),
        },
        {
          id: ids.wrcptB,
          organizationId: orgBId,
          integrationConfigId: ids.cfgB,
          replayKey: 'replay-b-001',
          requestTimestamp: recorded,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    });

    appPrisma = new PrismaService({
      datasources: { db: { url: buildSingleConnAppUrl() } },
    });
    await appPrisma.$connect();
  });

  afterAll(async () => {
    if (appPrisma) {
      await appPrisma.$disconnect();
    }
    if (adminPrisma) {
      await cleanupTestTenants();
      await adminPrisma.$disconnect();
    }
  });

  async function selectAll25Tables(client: PrismaClient | Prisma.TransactionClient) {
    return [
      { table: 'subscriptions', rows: await client.subscription.findMany() },
      { table: 'vehicles', rows: await client.vehicle.findMany() },
      { table: 'drivers', rows: await client.driver.findMany() },
      { table: 'vehicle_assignments', rows: await client.vehicleAssignment.findMany() },
      { table: 'routes', rows: await client.route.findMany() },
      { table: 'trips', rows: await client.trip.findMany() },
      { table: 'trip_events', rows: await client.tripEvent.findMany() },
      { table: 'fuel_records', rows: await client.fuelRecord.findMany() },
      { table: 'maintenance_schedules', rows: await client.maintenanceSchedule.findMany() },
      { table: 'maintenance_records', rows: await client.maintenanceRecord.findMany() },
      { table: 'documents', rows: await client.document.findMany() },
      { table: 'alerts', rows: await client.alert.findMany() },
      { table: 'notifications', rows: await client.notification.findMany() },
      { table: 'gps_devices', rows: await client.gpsDevice.findMany() },
      { table: 'vehicle_locations', rows: await client.vehicleLocation.findMany() },
      { table: 'telemetry_events', rows: await client.telemetryEvent.findMany() },
      { table: 'geofences', rows: await client.geofence.findMany() },
      { table: 'geofence_vehicles', rows: await client.geofenceVehicle.findMany() },
      { table: 'geofence_events', rows: await client.geofenceEvent.findMany() },
      { table: 'webhook_receipts', rows: await client.webhookReceipt.findMany() },
      { table: 'organization_memberships', rows: await client.organizationMembership.findMany() },
      { table: 'user_sessions', rows: await client.userSession.findMany() },
      { table: 'organization_invitations', rows: await client.organizationInvitation.findMany() },
      { table: 'integration_configs', rows: await client.integrationConfig.findMany() },
      { table: 'audit_logs', rows: await client.auditLog.findMany() },
    ];
  }

  it('verifies fleetos_app & fleetos_auth_definer least-privilege roles and FORCE RLS on all 25 tables', async () => {
    const roles = await adminPrisma.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('fleetos_app', 'fleetos_auth_definer') ORDER BY rolname`;

    expect(roles).toHaveLength(2);
    for (const r of roles) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
    }

    const rlsTables = await adminPrisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relkind = 'r'`;

    const byName = new Map(rlsTables.map((t) => [t.relname, t]));
    for (const tbl of ALL_TENANT_TABLES) {
      const entry = byName.get(tbl);
      expect(entry, `Missing table ${tbl}`).toBeDefined();
      expect(entry?.relrowsecurity, `RLS disabled on ${tbl}`).toBe(true);
      expect(entry?.relforcerowsecurity, `FORCE RLS missing on ${tbl}`).toBe(true);
    }

    // Confirm fleetos_auth_definer has ZERO SELECT/INSERT/UPDATE/DELETE privileges on core fleet/telemetry tables.
    for (const tbl of CORE_FLEET_TABLES) {
      const priv = await adminPrisma.$queryRaw<Array<{ can_read: boolean; can_write: boolean }>>`
        SELECT
          has_table_privilege('fleetos_auth_definer', ${'public.' + tbl}, 'SELECT') AS can_read,
          has_table_privilege('fleetos_auth_definer', ${'public.' + tbl}, 'INSERT, UPDATE, DELETE') AS can_write
      `;
      expect(priv[0]?.can_read, `fleetos_auth_definer unexpectedly reads ${tbl}`).toBe(false);
      expect(priv[0]?.can_write, `fleetos_auth_definer unexpectedly writes ${tbl}`).toBe(false);
    }
  });

  it('fails closed on missing or invalid/malformed tenant context across all 25 tables', async () => {
    const unscopedResults = await selectAll25Tables(appPrisma);
    for (const entry of unscopedResults) {
      expect(entry.rows, `Expected 0 unscoped rows in ${entry.table}`).toHaveLength(0);
    }

    await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', 'invalid-tenant-uuid', true)`;
      const malformedResults = await selectAll25Tables(tx);
      for (const entry of malformedResults) {
        expect(entry.rows, `Expected 0 malformed-GUC rows in ${entry.table}`).toHaveLength(0);
      }

      await expect(
        tx.vehicle.create({
          data: {
            organizationId: orgAId,
            registrationNumber: 'MALFORMED-CTX',
            name: 'Blocked',
            vehicleType: 'TRUCK',
            manufacturer: 'MAN',
            model: 'TGX',
            year: 2025,
          },
        }),
      ).rejects.toThrow(/row-level security policy/i);
    });
  });

  it('isolates Tenant A reads, updates, and deletes from Tenant B across all 25 tables', async () => {
    await appPrisma.runInTenantTransaction(orgAId, async (tx) => {
      const scoped = await selectAll25Tables(tx);
      for (const entry of scoped) {
        expect(entry.rows.length, `Expected Tenant A rows in ${entry.table}`).toBeGreaterThanOrEqual(1);
        for (const row of entry.rows) {
          const rec = row as { organizationId?: string; activeOrganizationId?: string };
          const ownerOrg = rec.organizationId ?? rec.activeOrganizationId;
          expect(ownerOrg, `Cross-tenant leak in ${entry.table}`).toBe(orgAId);
        }
      }

      // Cross-tenant UPDATE and DELETE targeting Tenant B IDs MUST touch 0 rows on ALL 25 tables.
      expect((await tx.subscription.updateMany({ where: { id: ids.subB }, data: { maxVehicles: 999 } })).count).toBe(0);
      expect((await tx.vehicle.updateMany({ where: { id: ids.vehB }, data: { name: 'Tampered' } })).count).toBe(0);
      expect((await tx.driver.updateMany({ where: { id: ids.drvB }, data: { fullName: 'Tampered' } })).count).toBe(0);
      expect((await tx.vehicleAssignment.updateMany({ where: { id: ids.asgB }, data: { isActive: false } })).count).toBe(0);
      expect((await tx.route.updateMany({ where: { id: ids.routeB }, data: { name: 'Tampered' } })).count).toBe(0);
      expect((await tx.trip.updateMany({ where: { id: ids.tripB }, data: { origin: 'Tampered' } })).count).toBe(0);
      expect((await tx.tripEvent.updateMany({ where: { id: ids.tevtB }, data: { notes: 'Tampered' } })).count).toBe(0);
      expect((await tx.fuelRecord.updateMany({ where: { id: ids.fuelB }, data: { liters: 999 } })).count).toBe(0);
      expect((await tx.maintenanceSchedule.updateMany({ where: { id: ids.mschB }, data: { title: 'Tampered' } })).count).toBe(0);
      expect((await tx.maintenanceRecord.updateMany({ where: { id: ids.mrecB }, data: { description: 'Tampered' } })).count).toBe(0);
      expect((await tx.document.updateMany({ where: { id: ids.docB }, data: { title: 'Tampered' } })).count).toBe(0);
      expect((await tx.alert.updateMany({ where: { id: ids.alertB }, data: { description: 'Tampered' } })).count).toBe(0);
      expect((await tx.notification.updateMany({ where: { id: ids.notifB }, data: { title: 'Tampered' } })).count).toBe(0);
      expect((await tx.gpsDevice.updateMany({ where: { id: ids.devB }, data: { hardwareModel: 'Tampered' } })).count).toBe(0);
      expect((await tx.vehicleLocation.updateMany({ where: { id: ids.vlocB }, data: { speedKmh: 999 } })).count).toBe(0);
      expect((await tx.telemetryEvent.updateMany({ where: { id: ids.telB }, data: { speedKmh: 999 } })).count).toBe(0);
      expect((await tx.geofence.updateMany({ where: { id: ids.gfB }, data: { name: 'Tampered' } })).count).toBe(0);
      expect(
        (
          await tx.geofenceVehicle.updateMany({
            where: { geofenceId: ids.gfB, vehicleId: ids.vehB },
            data: { lastInside: true },
          })
        ).count,
      ).toBe(0);
      expect((await tx.geofenceEvent.updateMany({ where: { id: ids.gevtB }, data: { eventType: GeofenceEventType.EXIT } })).count).toBe(0);
      expect((await tx.webhookReceipt.updateMany({ where: { id: ids.wrcptB }, data: { replayKey: 'tampered' } })).count).toBe(0);
      expect((await tx.organizationMembership.updateMany({ where: { id: ids.memB }, data: { status: 'SUSPENDED' } })).count).toBe(0);
      expect((await tx.userSession.updateMany({ where: { id: ids.sessB }, data: { revokedAt: new Date() } })).count).toBe(0);
      expect((await tx.organizationInvitation.updateMany({ where: { id: ids.invB }, data: { email: 'tampered@x.com' } })).count).toBe(0);
      expect((await tx.integrationConfig.updateMany({ where: { id: ids.cfgB }, data: { name: 'Tampered' } })).count).toBe(0);
      expect((await tx.auditLog.updateMany({ where: { id: ids.auditB }, data: { action: 'TAMPERED' } })).count).toBe(0);

      expect((await tx.subscription.deleteMany({ where: { id: ids.subB } })).count).toBe(0);
      expect((await tx.geofenceEvent.deleteMany({ where: { id: ids.gevtB } })).count).toBe(0);
      expect((await tx.geofenceVehicle.deleteMany({ where: { geofenceId: ids.gfB, vehicleId: ids.vehB } })).count).toBe(0);
      expect((await tx.geofence.deleteMany({ where: { id: ids.gfB } })).count).toBe(0);
      expect((await tx.webhookReceipt.deleteMany({ where: { id: ids.wrcptB } })).count).toBe(0);
      expect((await tx.telemetryEvent.deleteMany({ where: { id: ids.telB } })).count).toBe(0);
      expect((await tx.vehicleLocation.deleteMany({ where: { id: ids.vlocB } })).count).toBe(0);
      expect((await tx.gpsDevice.deleteMany({ where: { id: ids.devB } })).count).toBe(0);
      expect((await tx.integrationConfig.deleteMany({ where: { id: ids.cfgB } })).count).toBe(0);
      expect((await tx.notification.deleteMany({ where: { id: ids.notifB } })).count).toBe(0);
      expect((await tx.alert.deleteMany({ where: { id: ids.alertB } })).count).toBe(0);
      expect((await tx.document.deleteMany({ where: { id: ids.docB } })).count).toBe(0);
      expect((await tx.maintenanceRecord.deleteMany({ where: { id: ids.mrecB } })).count).toBe(0);
      expect((await tx.maintenanceSchedule.deleteMany({ where: { id: ids.mschB } })).count).toBe(0);
      expect((await tx.fuelRecord.deleteMany({ where: { id: ids.fuelB } })).count).toBe(0);
      expect((await tx.tripEvent.deleteMany({ where: { id: ids.tevtB } })).count).toBe(0);
      expect((await tx.trip.deleteMany({ where: { id: ids.tripB } })).count).toBe(0);
      expect((await tx.route.deleteMany({ where: { id: ids.routeB } })).count).toBe(0);
      expect((await tx.vehicleAssignment.deleteMany({ where: { id: ids.asgB } })).count).toBe(0);
      expect((await tx.driver.deleteMany({ where: { id: ids.drvB } })).count).toBe(0);
      expect((await tx.vehicle.deleteMany({ where: { id: ids.vehB } })).count).toBe(0);
      expect((await tx.organizationInvitation.deleteMany({ where: { id: ids.invB } })).count).toBe(0);
      expect((await tx.userSession.deleteMany({ where: { id: ids.sessB } })).count).toBe(0);
      expect((await tx.organizationMembership.deleteMany({ where: { id: ids.memB } })).count).toBe(0);
      expect((await tx.auditLog.deleteMany({ where: { id: ids.auditB } })).count).toBe(0);
    });
  });

  it('blocks cross-tenant INSERT (WITH CHECK) across all 25 tables while scoped to Tenant A', async () => {
    const crossInserts: Array<{ table: string; exec: (tx: Prisma.TransactionClient) => Promise<unknown> }> = [
      {
        table: 'subscriptions',
        exec: (tx) => tx.subscription.create({ data: { organizationId: orgCId } }),
      },
      {
        table: 'vehicles',
        exec: (tx) =>
          tx.vehicle.create({
            data: {
              organizationId: orgBId,
              registrationNumber: 'RLS-B-CROSS',
              name: 'Cross',
              vehicleType: 'TRUCK',
              manufacturer: 'MAN',
              model: 'TGX',
              year: 2025,
            },
          }),
      },
      {
        table: 'drivers',
        exec: (tx) =>
          tx.driver.create({
            data: {
              organizationId: orgBId,
              employeeId: 'DRV-B-CROSS',
              fullName: 'Cross Driver',
              licenceNumber: 'LIC-CROSS',
            },
          }),
      },
      {
        table: 'vehicle_assignments',
        exec: (tx) =>
          tx.vehicleAssignment.create({
            data: { organizationId: orgBId, vehicleId: ids.vehB, driverId: ids.drvB },
          }),
      },
      {
        table: 'routes',
        exec: (tx) =>
          tx.route.create({
            data: {
              organizationId: orgBId,
              name: 'Cross Route',
              originLabel: 'X',
              destinationLabel: 'Y',
            },
          }),
      },
      {
        table: 'trips',
        exec: (tx) =>
          tx.trip.create({
            data: {
              organizationId: orgBId,
              vehicleId: ids.vehB,
              origin: 'X',
              destination: 'Y',
              plannedDeparture: new Date(),
              expectedArrival: new Date(Date.now() + 3600_000),
            },
          }),
      },
      {
        table: 'trip_events',
        exec: (tx) =>
          tx.tripEvent.create({
            data: { organizationId: orgBId, tripId: ids.tripB, eventType: 'CROSS' },
          }),
      },
      {
        table: 'fuel_records',
        exec: (tx) =>
          tx.fuelRecord.create({
            data: {
              organizationId: orgBId,
              vehicleId: ids.vehB,
              liters: 10,
              costAmount: 20,
              odometerKm: 2050,
            },
          }),
      },
      {
        table: 'maintenance_schedules',
        exec: (tx) =>
          tx.maintenanceSchedule.create({
            data: { organizationId: orgBId, vehicleId: ids.vehB, title: 'Cross' },
          }),
      },
      {
        table: 'maintenance_records',
        exec: (tx) =>
          tx.maintenanceRecord.create({
            data: {
              organizationId: orgBId,
              vehicleId: ids.vehB,
              type: MaintenanceType.REPAIR,
              description: 'Cross',
            },
          }),
      },
      {
        table: 'documents',
        exec: (tx) =>
          tx.document.create({
            data: {
              organizationId: orgBId,
              entityType: DocumentEntityType.VEHICLE,
              entityId: ids.vehB,
              title: 'Cross Doc',
              category: 'PERMIT',
              storageKey: 'org-b/docs/cross-doc.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 512,
            },
          }),
      },
      {
        table: 'alerts',
        exec: (tx) =>
          tx.alert.create({
            data: {
              organizationId: orgBId,
              type: AlertType.DEVICE_OFFLINE,
              description: 'Cross Alert',
            },
          }),
      },
      {
        table: 'notifications',
        exec: (tx) =>
          tx.notification.create({
            data: {
              organizationId: orgBId,
              userId: userBId,
              title: 'Cross Notif',
              body: 'Blocked',
            },
          }),
      },
      {
        table: 'gps_devices',
        exec: (tx) =>
          tx.gpsDevice.create({
            data: {
              organizationId: orgBId,
              integrationConfigId: ids.cfgB,
              deviceIdentifier: 'DEV-B-CROSS',
            },
          }),
      },
      {
        table: 'vehicle_locations',
        exec: (tx) =>
          tx.vehicleLocation.create({
            data: {
              organizationId: orgBId,
              vehicleId: ids.vehB2,
              deviceId: ids.devB,
              latitude: 28.6,
              longitude: 77.2,
              dataSource: TelemetryDataSource.WEBHOOK,
              recordedAt: new Date(),
            },
          }),
      },
      {
        table: 'telemetry_events',
        exec: (tx) =>
          tx.telemetryEvent.create({
            data: {
              organizationId: orgBId,
              vehicleId: ids.vehB,
              deviceId: ids.devB,
              latitude: 28.6,
              longitude: 77.2,
              dataSource: TelemetryDataSource.WEBHOOK,
              recordedAt: new Date('2026-12-05T11:30:00Z'),
            },
          }),
      },
      {
        table: 'geofences',
        exec: (tx) =>
          tx.geofence.create({
            data: {
              organizationId: orgBId,
              name: 'Cross GF',
              shapeType: GeofenceShapeType.CIRCLE,
              centerLat: 28.6,
              centerLng: 77.2,
              radiusMeters: 200,
            },
          }),
      },
      {
        table: 'geofence_vehicles',
        exec: (tx) =>
          tx.geofenceVehicle.create({
            data: { geofenceId: ids.gfB, vehicleId: ids.vehB2, organizationId: orgBId },
          }),
      },
      {
        table: 'geofence_events',
        exec: (tx) =>
          tx.geofenceEvent.create({
            data: {
              organizationId: orgBId,
              geofenceId: ids.gfB,
              vehicleId: ids.vehB,
              eventType: GeofenceEventType.EXIT,
            },
          }),
      },
      {
        table: 'webhook_receipts',
        exec: (tx) =>
          tx.webhookReceipt.create({
            data: {
              organizationId: orgBId,
              integrationConfigId: ids.cfgB,
              replayKey: 'cross-replay-key',
              requestTimestamp: new Date(),
              expiresAt: new Date(Date.now() + 300_000),
            },
          }),
      },
      {
        table: 'organization_memberships',
        exec: (tx) =>
          tx.organizationMembership.create({
            data: { organizationId: orgBId, userId: userAId, roleId: ownerRoleId },
          }),
      },
      {
        table: 'user_sessions',
        exec: (tx) =>
          tx.userSession.create({
            data: {
              userId: userBId,
              activeOrganizationId: orgBId,
              refreshTokenHash: 'cross-refresh-hash',
              expiresAt: new Date(Date.now() + 3600_000),
            },
          }),
      },
      {
        table: 'organization_invitations',
        exec: (tx) =>
          tx.organizationInvitation.create({
            data: {
              organizationId: orgBId,
              email: 'cross@fleetos.local',
              roleId: ownerRoleId,
              tokenHash: 'cross-invite-hash',
              expiresAt: new Date(Date.now() + 3600_000),
            },
          }),
      },
      {
        table: 'integration_configs',
        exec: (tx) =>
          tx.integrationConfig.create({
            data: {
              organizationId: orgBId,
              providerId: webhookProviderId,
              name: 'Cross Config',
              credentialsEncrypted: 'cross-cipher',
            },
          }),
      },
      {
        table: 'audit_logs',
        exec: (tx) =>
          tx.auditLog.create({
            data: {
              organizationId: orgBId,
              actorUserId: userAId,
              action: 'CROSS_AUDIT',
              resourceType: 'Vehicle',
            },
          }),
      },
    ];

    expect(crossInserts).toHaveLength(25);
    for (const attempt of crossInserts) {
      await expect(
        appPrisma.runInTenantTransaction(orgAId, (tx) => attempt.exec(tx)),
        `Expected RLS WITH CHECK error on ${attempt.table}`,
      ).rejects.toThrow(/row-level security policy/i);
    }
  });

  it('resets tenant GUC on commit so single-connection pooling never leaks across requests', async () => {
    const inside = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.vehicle.findMany());
    expect(inside).toHaveLength(1);

    const setting = await appPrisma.$queryRaw<Array<{ current_org: string | null }>>`
      SELECT NULLIF(current_setting('app.current_organization_id', true), '') AS current_org
    `;
    expect(setting[0]?.current_org ?? null).toBeNull();

    const afterPoolReuse = await selectAll25Tables(appPrisma);
    for (const entry of afterPoolReuse) {
      expect(entry.rows, `Pooled leak in ${entry.table}`).toHaveLength(0);
    }
  });

  it('rejects GUC spoofing, SET ROLE impersonation, and unauthorized SECURITY DEFINER operations', async () => {
    // 1. Custom GUC spoofing must yield 0 rows everywhere
    await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.system_auth_context', 'fleetos_auth_lookup', true)`;
      const spoofed = await selectAll25Tables(tx);
      for (const entry of spoofed) {
        expect(entry.rows, `Spoofed system GUC leaked ${entry.table}`).toHaveLength(0);
      }
    });

    // 2. Role impersonation blocked
    await expect(appPrisma.$executeRaw`SET ROLE fleetos_auth_definer`).rejects.toThrow(
      /permission denied/i,
    );

    // 3. Wrong userId cannot inspect or revoke Tenant A's valid session
    expect(await appPrisma.verifyAccessSessionById(ids.sessA, userBId)).toBeNull();
    expect(await appPrisma.revokeUserSession(ids.sessA, userBId)).toBe(0);

    // 4. Switching into Org B without membership returns false & leaves session untouched
    expect(await appPrisma.switchUserSessionOrganization(ids.sessA, userAId, orgBId)).toBe(false);
    const verified = await appPrisma.verifyAccessSessionById(ids.sessA, userAId);
    expect(verified?.activeOrganizationId).toBe(orgAId);

    // 5. System audit log insert works strictly with null org and remains invisible to tenant queries
    await appPrisma.insertSystemAuditLog({
      actorUserId: userAId,
      action: 'TEST_NULL_ORG_AUDIT',
      resourceType: 'User',
      resourceId: userAId,
      ipAddress: '127.0.0.1',
      userAgent: 'vitest-rls',
    });
    const orgAAudits = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.auditLog.findMany());
    expect(orgAAudits.map((a) => a.action)).toEqual(['TEST_A']);

    // Clean system audit test entry
    await adminPrisma.auditLog.deleteMany({
      where: { action: 'TEST_NULL_ORG_AUDIT', actorUserId: userAId },
    });
  });
});
