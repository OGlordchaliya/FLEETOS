import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  DataOrigin as PrismaDataOrigin,
  Prisma,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import { AuthContext, PermissionCode, Role, TripStatus } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import {
  AuditService,
  buildAuditIdempotencyKey,
  sanitizeAuditMetadata,
} from '../../src/audit/audit.service';
import { HealthService } from '../../src/health/health.service';
import {
  DispatchEligibilityService,
  isRetryableConcurrencyError,
  RetryableDispatchLockError,
} from '../../src/trips/dispatch-eligibility.service';
import { TripsService } from '../../src/trips/trips.service';

interface LockRecord {
  table: 'vehicles' | 'drivers' | 'trips' | 'unknown';
  ids: string[];
}

function extractSqlAndParams(firstArg: unknown, restArgs: unknown[]): { sql: string; values: unknown[] } {
  if (firstArg && typeof firstArg === 'object' && !Array.isArray(firstArg)) {
    const obj = firstArg as { sql?: string; text?: string; strings?: readonly string[]; values?: unknown[] };
    const sql =
      typeof obj.sql === 'string'
        ? obj.sql
        : typeof obj.text === 'string'
          ? obj.text
          : Array.isArray(obj.strings)
            ? obj.strings.join('?')
            : '';
    return { sql, values: Array.isArray(obj.values) ? obj.values : restArgs };
  }
  if (Array.isArray(firstArg)) {
    return { sql: firstArg.join('?'), values: restArgs };
  }
  return { sql: String(firstArg ?? ''), values: restArgs };
}

function classifyLockedTable(sql: string): LockRecord['table'] {
  const normalized = sql.toLowerCase();
  if (normalized.includes('"public"."vehicles"') || normalized.includes('from vehicles')) return 'vehicles';
  if (normalized.includes('"public"."drivers"') || normalized.includes('from drivers')) return 'drivers';
  if (normalized.includes('"public"."trips"') || normalized.includes('from trips')) return 'trips';
  return 'unknown';
}

describe('P1 Trip Concurrency Lock Ordering & P2 Failed-Dispatch Audit Durability', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const actor: AuthContext = {
    userId,
    sessionId: 'sess-conc-1',
    organizationId: orgId,
    email: 'dispatcher@fleetos.test',
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  };

  it('acquires single-pass canonical Vehicles -> Drivers -> Trips locks across createTrip, assignTrip, and updateStatus', async () => {
    const vehA = '00000000-0000-4000-8000-00000000000a';
    const vehB = '00000000-0000-4000-8000-00000000000b';
    const drvA = '00000000-0000-4000-8000-00000000001a';
    const drvB = '00000000-0000-4000-8000-00000000001b';
    const trip1Id = '00000000-0000-4000-8000-000000000021';
    const trip2Id = '00000000-0000-4000-8000-000000000022';

    const lockEvents: LockRecord[] = [];
    const vehicles = new Map<string, any>([
      [
        vehB,
        {
          id: vehB,
          organizationId: orgId,
          registrationNumber: 'MH12-TRKB',
          status: PrismaVehicleStatus.ACTIVE,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        },
      ],
      [
        vehA,
        {
          id: vehA,
          organizationId: orgId,
          registrationNumber: 'MH12-TRKA',
          status: PrismaVehicleStatus.ACTIVE,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        },
      ],
    ]);
    const drivers = new Map<string, any>([
      [
        drvB,
        {
          id: drvB,
          organizationId: orgId,
          fullName: 'Driver B',
          employmentStatus: 'ACTIVE',
          availabilityStatus: 'AVAILABLE',
          licenceNumber: 'MH14-2026001122',
          licenceExpiry: new Date('2030-01-01T00:00:00Z'),
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        },
      ],
      [
        drvA,
        {
          id: drvA,
          organizationId: orgId,
          fullName: 'Driver A',
          employmentStatus: 'ACTIVE',
          availabilityStatus: 'AVAILABLE',
          licenceNumber: 'MH14-2026003344',
          licenceExpiry: new Date('2030-01-01T00:00:00Z'),
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        },
      ],
    ]);
    const trips = new Map<string, any>([
      [
        trip1Id,
        {
          id: trip1Id,
          organizationId: orgId,
          status: PrismaTripStatus.ASSIGNED,
          version: 1,
          vehicleId: vehB,
          driverId: drvB,
          routeId: null,
          origin: 'Depot A',
          destination: 'Hub B',
          plannedDeparture: new Date('2026-12-31T08:00:00Z'),
          expectedArrival: new Date('2026-12-31T12:00:00Z'),
          actualDeparture: null,
          actualArrival: null,
          createdAt: new Date('2026-12-30T10:00:00Z'),
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
          vehicle: vehicles.get(vehB),
          driver: drivers.get(drvB),
        },
      ],
    ]);

    const tx = {
      $queryRaw: vi.fn(async (firstArg: unknown, ...restArgs: unknown[]) => {
        const { sql, values } = extractSqlAndParams(firstArg, restArgs);
        if (sql.toUpperCase().includes('FOR UPDATE')) {
          const table = classifyLockedTable(sql);
          const flatIds = values.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => typeof v === 'string');
          const matchedIds = flatIds.filter((id) => id !== orgId);
          lockEvents.push({ table, ids: matchedIds });
          return matchedIds.map((id) => ({ id }));
        }
        return [];
      }),
      vehicle: {
        findFirst: vi.fn(async ({ where }: any) => {
          const v = vehicles.get(where.id);
          return v && v.organizationId === where.organizationId && !v.deletedAt ? v : null;
        }),
      },
      driver: {
        findFirst: vi.fn(async ({ where }: any) => {
          const d = drivers.get(where.id);
          return d && d.organizationId === where.organizationId && !d.deletedAt ? d : null;
        }),
      },
      vehicleAssignment: {
        findFirst: vi.fn(async () => null),
      },
      trip: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where?.id && typeof where.id === 'string') {
            const t = trips.get(where.id);
            return t && t.organizationId === where.organizationId && !t.deletedAt ? t : null;
          }
          if (where?.OR || where?.vehicleId || where?.driverId) {
            for (const t of trips.values()) {
              if (
                t.organizationId === where.organizationId &&
                !t.deletedAt &&
                (!where.id?.not || t.id !== where.id.not) &&
                (!where.status?.in || where.status.in.includes(t.status))
              ) {
                const matchesVeh = where.vehicleId && t.vehicleId === where.vehicleId;
                const matchesDrv = where.driverId && t.driverId === where.driverId;
                const matchesOr = Array.isArray(where.OR)
                  ? where.OR.some(
                      (c: any) => (c.vehicleId && c.vehicleId === t.vehicleId) || (c.driverId && c.driverId === t.driverId),
                    )
                  : false;
                if (matchesVeh || matchesDrv || matchesOr) return t;
              }
            }
          }
          return null;
        }),
        create: vi.fn(async ({ data }: any) => {
          const created = {
            id: trip2Id,
            version: 1,
            actualDeparture: null,
            actualArrival: null,
            createdAt: new Date('2026-12-30T11:00:00Z'),
            deletedAt: null,
            ...data,
            vehicle: data.vehicleId ? vehicles.get(data.vehicleId) ?? null : null,
            driver: data.driverId ? drivers.get(data.driverId) ?? null : null,
          };
          trips.set(created.id, created);
          return created;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          const existing = trips.get(where.id);
          if (!existing || existing.organizationId !== where.organizationId || (where.version !== undefined && existing.version !== where.version)) {
            return { count: 0 };
          }
          const nextVersion = typeof data.version?.increment === 'number' ? existing.version + data.version.increment : existing.version + 1;
          const updated = {
            ...existing,
            ...data,
            version: nextVersion,
            vehicle: (data.vehicleId ?? existing.vehicleId) ? vehicles.get(data.vehicleId ?? existing.vehicleId) ?? null : null,
            driver: (data.driverId ?? existing.driverId) ? drivers.get(data.driverId ?? existing.driverId) ?? null : null,
          };
          trips.set(where.id, updated);
          return { count: 1 };
        }),
      },
      tripEvent: {
        create: vi.fn(async ({ data }: any) => ({ id: 'evt-1', ...data })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => ({ id: 'aud-1', ...data })),
      },
    };

    const prisma = {
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (client: any) => Promise<any>) => fn(tx)),
      auditLog: { create: tx.auditLog.create, findFirst: vi.fn(async () => null) },
      auditOutbox: {
        create: vi.fn(),
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
    };

    const auditService = new AuditService(prisma as any);
    const dispatchEligibility = new DispatchEligibilityService();
    const tripsService = new TripsService(prisma as any, auditService, dispatchEligibility);

    // 1. Reassignment in assignTrip locks ALL candidate Vehicles (sorted) -> Drivers (sorted) -> Trips in ONE canonical pass
    await tripsService.assignTrip(actor, trip1Id, { vehicleId: vehA, driverId: drvA });
    expect(lockEvents.map((e) => e.table)).toEqual([
      'vehicles',
      'vehicles',
      'drivers',
      'drivers',
      'trips',
    ]);
    expect(lockEvents[0]?.ids).toEqual([vehA]);
    expect(lockEvents[1]?.ids).toEqual([vehB]);
    expect(lockEvents[2]?.ids).toEqual([drvA]);
    expect(lockEvents[3]?.ids).toEqual([drvB]);
    expect(lockEvents[4]?.ids).toEqual([trip1Id]);

    // 2. createTrip with vehicle & driver locks Vehicles -> Drivers before conflict check
    lockEvents.length = 0;
    trips.set(trip1Id, { ...trips.get(trip1Id), status: PrismaTripStatus.COMPLETED });
    await tripsService.createTrip(actor, {
      origin: 'Hub A',
      destination: 'Hub C',
      plannedDeparture: '2027-01-02T08:00:00Z',
      expectedArrival: '2027-01-02T12:00:00Z',
      vehicleId: vehB,
      driverId: drvB,
    });
    expect(lockEvents.map((e) => e.table)).toEqual(['vehicles', 'drivers']);

    // 3. updateStatus NEVER acquires trip lock before vehicle/driver locks
    lockEvents.length = 0;
    await tripsService.updateStatus(actor, trip2Id, { status: TripStatus.IN_PROGRESS });
    expect(lockEvents.map((e) => e.table)).toEqual(['vehicles', 'drivers', 'trips']);
    expect(lockEvents[0]?.ids).toEqual([vehB]);
    expect(lockEvents[1]?.ids).toEqual([drvB]);
    expect(lockEvents[2]?.ids).toEqual([trip2Id]);
  });

  it('retries cleanly on RetryableDispatchLockError and SQLSTATE 40P01/40001, but does not retry validation errors', async () => {
    const tripDriftId = '00000000-0000-4000-8000-000000000031';
    const vehOld = '00000000-0000-4000-8000-000000000041';
    const vehNew = '00000000-0000-4000-8000-000000000042';
    const drvOld = '00000000-0000-4000-8000-000000000051';
    const drvNew = '00000000-0000-4000-8000-000000000052';
    const vehMaint = '00000000-0000-4000-8000-000000000061';

    let assignAttempts = 0;
    let firstPreRead = true;
    let currentTrip = {
      id: tripDriftId,
      organizationId: orgId,
      status: PrismaTripStatus.PLANNED,
      version: 1,
      vehicleId: null as string | null,
      driverId: null as string | null,
      routeId: null,
      origin: 'Mumbai',
      destination: 'Pune',
      plannedDeparture: new Date('2026-12-31T08:00:00Z'),
      expectedArrival: new Date('2026-12-31T12:00:00Z'),
      actualDeparture: null,
      actualArrival: null,
      createdAt: new Date('2026-12-30T09:00:00Z'),
      dataOrigin: PrismaDataOrigin.PRODUCTION,
      deletedAt: null,
    };

    const tx = {
      $queryRaw: vi.fn(async (firstArg: unknown, ...restArgs: unknown[]) => {
        const { sql, values } = extractSqlAndParams(firstArg, restArgs);
        if (sql.toUpperCase().includes('FOR UPDATE')) {
          const flatIds = values.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => typeof v === 'string');
          return flatIds.filter((id) => id !== orgId).map((id) => ({ id }));
        }
        return [];
      }),
      vehicle: {
        findFirst: vi.fn(async ({ where }: any) => ({
          id: where.id,
          organizationId: orgId,
          registrationNumber: 'MH12-TRK1',
          status: PrismaVehicleStatus.ACTIVE,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        })),
      },
      driver: {
        findFirst: vi.fn(async ({ where }: any) => ({
          id: where.id,
          organizationId: orgId,
          fullName: 'Driver 1',
          employmentStatus: 'ACTIVE',
          availabilityStatus: 'AVAILABLE',
          licenceNumber: 'MH14-2026009999',
          licenceExpiry: new Date('2030-01-01T00:00:00Z'),
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        })),
      },
      vehicleAssignment: { findFirst: vi.fn(async () => null) },
      trip: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where?.id === tripDriftId) {
            if (firstPreRead) {
              firstPreRead = false;
              return { ...currentTrip, vehicleId: null, driverId: null, status: PrismaTripStatus.PLANNED };
            }
            // Locked read discovers concurrent mutation to vehOld/drvOld -> triggers RetryableDispatchLockError once
            if (assignAttempts === 1) {
              return { ...currentTrip, vehicleId: vehOld, driverId: drvOld, status: PrismaTripStatus.ASSIGNED };
            }
            return currentTrip;
          }
          return null;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          currentTrip = {
            ...currentTrip,
            ...data,
            version: currentTrip.version + 1,
          };
          return where.id === tripDriftId ? { count: 1 } : { count: 0 };
        }),
      },
      tripEvent: { create: vi.fn(async () => ({ id: 'evt-1' })) },
      auditLog: { create: vi.fn(async () => ({ id: 'aud-1' })) },
    };

    const prisma = {
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (client: any) => Promise<any>) => {
        assignAttempts += 1;
        return fn(tx);
      }),
      auditLog: { create: vi.fn(async () => ({ id: 'aud-out' })), findFirst: vi.fn(async () => null) },
      auditOutbox: { create: vi.fn(async () => ({ id: 'ob-1' })) },
    };

    const tripsService = new TripsService(prisma as any, new AuditService(prisma as any), new DispatchEligibilityService());
    const result = await tripsService.assignTrip(actor, tripDriftId, {
      vehicleId: vehNew,
      driverId: drvNew,
    });

    expect(assignAttempts).toBe(2);
    expect(result.vehicleId).toBe(vehNew);

    // SQLSTATE 40P01 / 40001 detection helper
    expect(isRetryableConcurrencyError(new RetryableDispatchLockError('drift'))).toBe(true);
    expect(isRetryableConcurrencyError({ code: '40P01' })).toBe(true);
    expect(isRetryableConcurrencyError({ code: '40001' })).toBe(true);
    expect(isRetryableConcurrencyError({ code: 'P2034' })).toBe(true);
    expect(isRetryableConcurrencyError(new ConflictException('busy'))).toBe(false);

    // Deadlock 40P01 retries once and succeeds
    let deadlockAttempts = 0;
    const prismaDeadlock = {
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (client: any) => Promise<any>) => {
        deadlockAttempts += 1;
        if (deadlockAttempts === 1) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        }
        return fn(tx);
      }),
      auditLog: prisma.auditLog,
      auditOutbox: prisma.auditOutbox,
    };
    const tripsDeadlockService = new TripsService(
      prismaDeadlock as any,
      new AuditService(prismaDeadlock as any),
      new DispatchEligibilityService(),
    );
    await tripsDeadlockService.updateStatus(actor, tripDriftId, { status: TripStatus.IN_PROGRESS });
    expect(deadlockAttempts).toBe(2);

    // Validation / BadRequestException does NOT retry and preserves caller exception while logging durable audit
    let conflictAttempts = 0;
    const conflictTx = {
      ...tx,
      vehicle: {
        findFirst: vi.fn(async () => ({
          id: vehMaint,
          organizationId: orgId,
          registrationNumber: 'MH12-MAINT',
          status: PrismaVehicleStatus.MAINTENANCE,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          deletedAt: null,
        })),
      },
    };
    const durableSpy = vi.fn(async () => ({
      persisted: 'audit_log' as const,
      idempotencyKey: 'mock-idem-key',
      attempts: 1,
    }));
    const conflictAudit = new AuditService(prisma as any);
    conflictAudit.recordDurableEvent = durableSpy as any;
    const conflictPrisma = {
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (client: any) => Promise<any>) => {
        conflictAttempts += 1;
        return fn(conflictTx);
      }),
      auditLog: prisma.auditLog,
      auditOutbox: prisma.auditOutbox,
    };
    const tripsConflictService = new TripsService(
      conflictPrisma as any,
      conflictAudit,
      new DispatchEligibilityService(),
    );
    await expect(
      tripsConflictService.createTrip(actor, {
        origin: 'A',
        destination: 'B',
        plannedDeparture: '2026-12-31T08:00:00Z',
        expectedArrival: '2026-12-31T12:00:00Z',
        vehicleId: vehMaint,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(conflictAttempts).toBe(1);
    expect(durableSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgId,
        action: 'TRIP_DISPATCH_VALIDATION_FAILED',
      }),
      expect.objectContaining({ throwOnTotalFailure: false }),
    );
  });

  it('guarantees durable audit logging, deduplication, outbox fallback/drain, recursive sanitization, and observable health degradation', async () => {
    const sanitized = sanitizeAuditMetadata({
      nested: {
        webhookSecret: 'super-secret-value',
        safeConnectionNote: 'postgresql://fleetos_admin:TopSecretPass@localhost:5432/fleetos',
        safeField: 'vehicle-123',
        list: [{ apiToken: 'tok-xyz' }, 'https://user:pw123@example.com/hook'],
      },
    }) as any;
    expect(sanitized.nested.webhookSecret).toBe('[REDACTED]');
    expect(sanitized.nested.safeConnectionNote).toBe('postgresql://fleetos_admin:***@localhost:5432/fleetos');
    expect(sanitized.nested.safeField).toBe('vehicle-123');
    expect(sanitized.nested.list[0].apiToken).toBe('[REDACTED]');
    expect(sanitized.nested.list[1]).toBe('https://user:***@example.com/hook');

    const keyA = buildAuditIdempotencyKey({
      organizationId: orgId,
      actorUserId: userId,
      action: 'trip.dispatch_rejected',
      resourceType: 'trip',
      resourceId: 't-1',
    });
    const keyB = buildAuditIdempotencyKey({
      organizationId: orgId,
      actorUserId: userId,
      action: 'trip.dispatch_rejected',
      resourceType: 'trip',
      resourceId: 't-1',
    });
    const keyC = buildAuditIdempotencyKey({
      organizationId: orgId,
      actorUserId: userId,
      action: 'trip.dispatch_rejected',
      resourceType: 'trip',
      resourceId: 't-2',
    });
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);

    // P2002 dedup does not write outbox or degrade health
    const dedupPrisma = {
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (c: any) => Promise<any>) => fn(dedupPrisma)),
      auditLog: {
        create: vi.fn(async () => {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }),
        findFirst: vi.fn(async () => ({ id: 'existing-log' })),
      },
      auditOutbox: { create: vi.fn() },
    };
    const dedupAudit = new AuditService(dedupPrisma as any);
    await dedupAudit.recordDurableEvent(
      {
        organizationId: orgId,
        actorUserId: userId,
        action: 'trip.dispatch_rejected',
        resourceType: 'trip',
        resourceId: 't-1',
        idempotencyKey: keyA,
      },
      { maxAttempts: 2, retryDelayMs: 1 },
    );
    expect(dedupPrisma.auditOutbox.create).not.toHaveBeenCalled();
    expect(dedupAudit.getReliabilityStatus().status).toBe('healthy');

    // Transient audit_logs failure persists into audit_outbox, exposes degradation in HealthService, and drains cleanly on recovery
    const outboxRows: any[] = [];
    const directFailAuditLogs: any[] = [];
    let allowAuditInsert = false;

    const fallbackPrisma: any = {
      isDatabaseReady: vi.fn(async () => true),
      runInTenantTransaction: vi.fn(async (_orgId: string, fn: (c: any) => Promise<any>) => fn(fallbackPrisma)),
      $queryRaw: vi.fn(async () => 1),
      auditLog: {
        findFirst: vi.fn(async ({ where }: any) =>
          directFailAuditLogs.find((r) => r.idempotencyKey === where?.idempotencyKey) ?? null,
        ),
        create: vi.fn(async ({ data }: any) => {
          if (!allowAuditInsert) {
            throw new Error('temporary audit_logs lock timeout');
          }
          const created = { id: `log-${directFailAuditLogs.length + 1}`, ...data };
          directFailAuditLogs.push(created);
          return created;
        }),
      },
      auditOutbox: {
        create: vi.fn(async ({ data }: any) => {
          const row = { id: `ob-${outboxRows.length + 1}`, status: 'PENDING', attempts: 0, ...data };
          outboxRows.push(row);
          return row;
        }),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const key = where?.organizationId_idempotencyKey?.idempotencyKey ?? create?.idempotencyKey;
          const existing = outboxRows.find((r) => r.idempotencyKey === key);
          if (existing) {
            existing.attempts += typeof update?.attempts?.increment === 'number' ? update.attempts.increment : 1;
            existing.lastError = update?.lastError ?? existing.lastError;
            existing.nextRetryAt = update?.nextRetryAt ?? existing.nextRetryAt;
            return existing;
          }
          const row = { id: `ob-${outboxRows.length + 1}`, status: 'PENDING', attempts: 1, ...create };
          outboxRows.push(row);
          return row;
        }),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async ({ where }: any) =>
          outboxRows.filter((r) => {
            if (r.organizationId !== where?.organizationId) return false;
            if (Array.isArray(where?.status?.in)) return where.status.in.includes(r.status);
            if (typeof where?.status === 'string') return r.status === where.status;
            return true;
          }),
        ),
        update: vi.fn(async ({ where, data }: any) => {
          const row = outboxRows.find((r) => r.id === where.id);
          Object.assign(row, data);
          return row;
        }),
        count: vi.fn(async () => outboxRows.filter((r) => r.status === 'PENDING' || r.status === 'FAILED').length),
      },
    };

    const auditService = new AuditService(fallbackPrisma);
    await auditService.recordDurableEvent(
      {
        organizationId: orgId,
        actorUserId: userId,
        action: 'trip.dispatch_rejected',
        resourceType: 'trip',
        resourceId: 'trip-99',
        idempotencyKey: 'idem-outbox-1',
        metadata: { token: 'secret-token', reason: 'Vehicle assigned elsewhere' },
      },
      { maxAttempts: 2, retryDelayMs: 1, throwOnTotalFailure: false },
    );

    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].metadataJson?.token).toBe('[REDACTED]');
    expect(auditService.getReliabilityStatus().status).toBe('degraded');
    expect(auditService.getReliabilityStatus().queuedToOutboxCount).toBe(1);

    const healthService = new HealthService(
      fallbackPrisma,
      {
        getConfig: () => ({ driver: 'inline', workersEnabled: false }),
        isAvailable: () => true,
        isConnected: () => true,
        getStatus: () => 'connected',
        ping: async () => true,
      } as any,
      { getRuntimeStatus: () => ({ role: 'api', queueDriver: 'inline', workerStatus: 'disabled', isReadyForJobs: true }) } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      auditService,
    );
    const readinessBeforeDrain = await healthService.getReadiness();
    expect(readinessBeforeDrain.auditReliability?.status).toBe('degraded');
    expect(readinessBeforeDrain.auditReliability?.queuedToOutboxCount).toBe(1);

    allowAuditInsert = true;
    const drainResult = await auditService.drainOutboxForOrganization(orgId, 20);
    expect(drainResult.delivered).toBe(1);
    expect(drainResult.failed).toBe(0);
    expect(outboxRows[0].status).toBe('DELIVERED');
    expect(directFailAuditLogs).toHaveLength(1);
    expect(directFailAuditLogs[0].action).toBe('trip.dispatch_rejected');
    expect(auditService.getReliabilityStatus().status).toBe('healthy');
  });
});
