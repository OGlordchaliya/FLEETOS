import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import {
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  VehicleStatus,
} from '@prisma/client';
import { AlertPriority, AlertType, DeviceConnectionStatus } from '@fleetos/shared-types';
import { Worker, type ConnectionOptions } from 'bullmq';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';
import { ReportExportJobsService } from '../reports/report-export-jobs.service';
import {
  closeBullMqResourceSafely,
  sanitizeConnectionErrorMessage,
  type BullMqClosableResource,
} from './queue.config';
import {
  JOB_DRAIN_AUDIT_OUTBOX,
  JOB_PURGE_EXPIRED_EXPORTS,
  JOB_PURGE_EXPIRED_RECEIPTS,
  JOB_SCAN_EXPIRING_DOCUMENTS,
  JOB_SWEEP_OFFLINE_DEVICES,
  MAINTENANCE_SWEEPER_QUEUE,
  MAX_REAPER_BATCHES_PER_ORG,
  ORG_SCAN_BATCH_LIMIT,
  REAPER_BATCH_LIMIT,
  type DrainAuditOutboxOutcome,
  type MaintenanceSweeperJobPayload,
  type PurgeExpiredExportsOutcome,
  type PurgeReceiptsOutcome,
  type SweepExpiringDocumentsOutcome,
  type SweepOfflineOutcome,
} from './queue.constants';
import { RedisService } from './redis.service';
import { WorkerHealthTracker, type WorkerComponentHealth } from './worker-health';

export interface MaintenanceSweeperJobLike {
  id?: string;
  name: string;
  data?: MaintenanceSweeperJobPayload;
}

@Injectable()
export class MaintenanceSweeperWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceSweeperWorker.name);
  private worker: Worker<MaintenanceSweeperJobPayload> | null = null;
  private destroyPromise: Promise<void> | null = null;
  private readonly healthTracker = new WorkerHealthTracker();

  constructor(
    private readonly redisService: RedisService,
    private readonly prisma: PrismaService,
    private readonly alertsService: AlertsService,
    private readonly auditService: AuditService,
    @Optional() private readonly reportExportJobsService?: ReportExportJobsService,
  ) {}

  onModuleInit(): void {
    const config = this.redisService.getConfig();
    if (!config.workersEnabled) {
      return;
    }

    this.healthTracker.markInitializing();
    const base = this.redisService.buildRedisOptions('worker-sweeper', false);
    if (!base) {
      this.healthTracker.markInitFailed(
        new Error('Redis connection options missing for MaintenanceSweeperWorker'),
      );
      return;
    }

    try {
      const worker = new Worker<MaintenanceSweeperJobPayload>(
        MAINTENANCE_SWEEPER_QUEUE,
        (job) => this.handleJob(job),
        {
          connection: base as ConnectionOptions,
          concurrency: 1,
          ...(config.queuePrefix ? { prefix: config.queuePrefix } : {}),
        },
      );

      this.healthTracker.attachWorkerEvents(worker, (sanitized) => {
        this.logger.warn(`MaintenanceSweeperWorker Redis error: ${sanitized}`);
      });

      this.worker = worker;
    } catch (error) {
      this.worker = null;
      this.healthTracker.markInitFailed(error);
      this.logger.error(
        `Failed to initialize MaintenanceSweeperWorker: ${sanitizeConnectionErrorMessage(error)}`,
      );
    }
  }

  getHealthStatus(redisHealthy: boolean): WorkerComponentHealth {
    return this.healthTracker.getHealth(
      this.redisService.getConfig().workersEnabled,
      this.worker,
      redisHealthy,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    this.destroyPromise = (async () => {
      this.healthTracker.markClosing();
      if (this.worker) {
        const worker = this.worker;
        this.worker = null;
        await closeBullMqResourceSafely(worker as unknown as BullMqClosableResource);
      }
      this.healthTracker.markClosed();
    })().finally(() => {
      this.destroyPromise = null;
    });
    return this.destroyPromise;
  }

  async handleJob(
    job: MaintenanceSweeperJobLike,
  ): Promise<
    | SweepOfflineOutcome
    | PurgeReceiptsOutcome
    | SweepExpiringDocumentsOutcome
    | PurgeExpiredExportsOutcome
    | DrainAuditOutboxOutcome
  > {
    if (job.name === JOB_SWEEP_OFFLINE_DEVICES) {
      return this.sweepOfflineDevices();
    }
    if (job.name === JOB_PURGE_EXPIRED_RECEIPTS) {
      return this.purgeExpiredWebhookReceipts();
    }
    if (job.name === JOB_SCAN_EXPIRING_DOCUMENTS) {
      return this.sweepExpiringDocuments();
    }
    if (job.name === JOB_PURGE_EXPIRED_EXPORTS) {
      return this.purgeExpiredReportExports();
    }
    if (job.name === JOB_DRAIN_AUDIT_OUTBOX) {
      return this.drainAuditOutbox();
    }
    throw new Error(`Unsupported maintenance sweeper job: ${job.name}`);
  }

  private async forEachActiveOrganization(
    targetOrganizationIds: readonly string[] | undefined,
    fn: (organizationId: string) => Promise<void>,
  ): Promise<number> {
    if (targetOrganizationIds) {
      for (const organizationId of targetOrganizationIds) {
        await fn(organizationId);
      }
      return targetOrganizationIds.length;
    }

    let organizationsScanned = 0;
    let afterId: string | null = null;
    while (true) {
      const orgIds = await this.prisma.listActiveOrganizationIdsBatch(
        afterId,
        ORG_SCAN_BATCH_LIMIT,
      );
      if (orgIds.length === 0) break;

      for (const organizationId of orgIds) {
        organizationsScanned++;
        await fn(organizationId);
      }

      if (orgIds.length < ORG_SCAN_BATCH_LIMIT) break;
      afterId = orgIds[orgIds.length - 1] ?? null;
    }
    return organizationsScanned;
  }

  /**
   * Scans active organizations via narrow SECURITY DEFINER org pagination and evaluates
   * device stale/offline transitions strictly inside per-tenant RLS transactions.
   */
  async sweepOfflineDevices(
    now = new Date(),
    targetOrganizationIds?: readonly string[],
  ): Promise<SweepOfflineOutcome> {
    let markedStale = 0;
    let markedOffline = 0;
    let alertsRaised = 0;
    let alertsDeduplicated = 0;

    const organizationsScanned = await this.forEachActiveOrganization(
      targetOrganizationIds,
      async (organizationId) => {
        const orgOutcome = await this.prisma.runInTenantTransaction(
          organizationId,
          async (tx) => {
            const candidates = await tx.gpsDevice.findMany({
              where: {
                organizationId,
                lastTelemetryAt: { not: null },
                connectionStatus: {
                  in: [PrismaDeviceConnectionStatus.ONLINE, PrismaDeviceConnectionStatus.STALE],
                },
                OR: [
                  { vehicleId: null },
                  {
                    vehicle: {
                      archivedAt: null,
                      status: { not: VehicleStatus.ARCHIVED },
                    },
                  },
                ],
              },
              select: {
                id: true,
                vehicleId: true,
                deviceIdentifier: true,
                connectionStatus: true,
                lastTelemetryAt: true,
                vehicle: {
                  select: { registrationNumber: true },
                },
              },
            });

            let orgStale = 0;
            let orgOffline = 0;
            let orgAlertsRaised = 0;
            let orgAlertsDeduplicated = 0;
            const offlineDeviceIds: string[] = [];

            for (const device of candidates) {
              if (!device.lastTelemetryAt) continue;
              const nextStatus = computeDeviceConnectionStatus(device.lastTelemetryAt, now);

              if (
                nextStatus === DeviceConnectionStatus.STALE &&
                device.connectionStatus !== PrismaDeviceConnectionStatus.STALE
              ) {
                await tx.gpsDevice.update({
                  where: { id: device.id },
                  data: { connectionStatus: PrismaDeviceConnectionStatus.STALE },
                });
                if (device.vehicleId) {
                  await tx.vehicleLocation.updateMany({
                    where: { organizationId, vehicleId: device.vehicleId },
                    data: { connectionStatus: PrismaDeviceConnectionStatus.STALE },
                  });
                }
                orgStale++;
              } else if (nextStatus === DeviceConnectionStatus.OFFLINE) {
                await tx.gpsDevice.update({
                  where: { id: device.id },
                  data: { connectionStatus: PrismaDeviceConnectionStatus.OFFLINE },
                });
                if (device.vehicleId) {
                  await tx.vehicleLocation.updateMany({
                    where: { organizationId, vehicleId: device.vehicleId },
                    data: { connectionStatus: PrismaDeviceConnectionStatus.OFFLINE },
                  });

                  const registrationNumber =
                    device.vehicle?.registrationNumber ?? device.deviceIdentifier;
                  // Commit alert atomically inside the same tenant transaction so transient alert errors
                  // roll back device OFFLINE transition cleanly rather than suppressing future sweeps.
                  const alertResult = await this.alertsService.createOrDeduplicate(
                    {
                      organizationId,
                      vehicleId: device.vehicleId,
                      type: AlertType.DEVICE_OFFLINE,
                      priority: AlertPriority.MEDIUM,
                      dedupKey: `device-offline:${device.id}`,
                      description: `GPS device ${device.deviceIdentifier} (${registrationNumber}) has been offline since ${device.lastTelemetryAt.toISOString()}.`,
                    },
                    tx,
                  );
                  if (alertResult.deduplicated) {
                    orgAlertsDeduplicated++;
                  } else {
                    orgAlertsRaised++;
                  }
                }

                orgOffline++;
                offlineDeviceIds.push(device.id);
              }
            }

            if (offlineDeviceIds.length > 0) {
              await this.auditService.record(
                {
                  organizationId,
                  actorUserId: null,
                  action: 'GPS_DEVICES_MARKED_OFFLINE',
                  resourceType: 'GpsDevice',
                  resourceId: null,
                  metadata: {
                    count: offlineDeviceIds.length,
                    deviceIds: offlineDeviceIds,
                  },
                },
                tx,
              );
            }

            return { orgStale, orgOffline, orgAlertsRaised, orgAlertsDeduplicated };
          },
        );

        markedStale += orgOutcome.orgStale;
        markedOffline += orgOutcome.orgOffline;
        alertsRaised += orgOutcome.orgAlertsRaised;
        alertsDeduplicated += orgOutcome.orgAlertsDeduplicated;
      },
    );

    return {
      organizationsScanned,
      markedStale,
      markedOffline,
      alertsRaised,
      alertsDeduplicated,
    };
  }

  /**
   * Purges expired webhook replay receipts inside per-tenant RLS transactions
   * using bounded batches to preserve FORCE ROW LEVEL SECURITY guarantees.
   */
  async purgeExpiredWebhookReceipts(
    now = new Date(),
    batchLimit = REAPER_BATCH_LIMIT,
    targetOrganizationIds?: readonly string[],
  ): Promise<PurgeReceiptsOutcome> {
    const safeBatchLimit = Math.min(Math.max(Math.trunc(batchLimit), 1), REAPER_BATCH_LIMIT);
    let deletedReceipts = 0;

    const organizationsScanned = await this.forEachActiveOrganization(
      targetOrganizationIds,
      async (organizationId) => {
        for (let batch = 0; batch < MAX_REAPER_BATCHES_PER_ORG; batch++) {
          const deletedInBatch = await this.prisma.runInTenantTransaction(
            organizationId,
            async (tx) => {
              const expired = await tx.webhookReceipt.findMany({
                where: {
                  organizationId,
                  expiresAt: { lt: now },
                },
                orderBy: { expiresAt: 'asc' },
                take: safeBatchLimit,
                select: { id: true },
              });

              if (expired.length === 0) return 0;

              const result = await tx.webhookReceipt.deleteMany({
                where: {
                  organizationId,
                  id: { in: expired.map((row) => row.id) },
                },
              });
              return result.count;
            },
          );

          deletedReceipts += deletedInBatch;
          if (deletedInBatch < safeBatchLimit) break;
        }
      },
    );

    return {
      organizationsScanned,
      deletedReceipts,
    };
  }

  /**
   * Scans compliance documents expiring within 30 days per tenant under FORCE RLS
   * and raises idempotent deduplicated DOCUMENT_EXPIRY alerts transactionally.
   */
  async sweepExpiringDocuments(
    now = new Date(),
    daysAhead = 30,
    targetOrganizationIds?: readonly string[],
  ): Promise<SweepExpiringDocumentsOutcome> {
    const threshold = new Date(now.getTime() + daysAhead * 86400 * 1000);
    let alertsRaised = 0;
    let alertsDeduplicated = 0;

    const organizationsScanned = await this.forEachActiveOrganization(
      targetOrganizationIds,
      async (organizationId) => {
        const outcome = await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
          const expiring = await tx.document.findMany({
            where: {
              organizationId,
              expiresAt: { not: null, lte: threshold },
              OR: [
                { expiryAlertedAt: null },
                { expiresAt: { lte: now } },
              ],
            },
            orderBy: { expiresAt: 'asc' },
            take: REAPER_BATCH_LIMIT,
            select: {
              id: true,
              title: true,
              category: true,
              entityType: true,
              entityId: true,
              expiresAt: true,
              expiryAlertedAt: true,
            },
          });

          let orgRaised = 0;
          let orgDedup = 0;
          for (const doc of expiring) {
            const isExpired = Boolean(doc.expiresAt && doc.expiresAt <= now);
            // Escalate from `doc-expiry:<id>` (HIGH warning) to distinct `doc-expired:<id>` (CRITICAL) once expired (AUDIT-NEW-13).
            if (doc.expiryAlertedAt != null && !isExpired) {
              continue;
            }
            const alertRes = await this.alertsService.createOrDeduplicate(
              {
                organizationId,
                vehicleId: doc.entityType === 'VEHICLE' ? doc.entityId : undefined,
                driverId: doc.entityType === 'DRIVER' ? doc.entityId : undefined,
                type: AlertType.DOCUMENT_EXPIRY,
                priority: isExpired ? AlertPriority.CRITICAL : AlertPriority.HIGH,
                dedupKey: isExpired ? `doc-expired:${doc.id}` : `doc-expiry:${doc.id}`,
                description: isExpired
                  ? `Document "${doc.title}" (${doc.category}) expired on ${doc.expiresAt?.toISOString().slice(0, 10) ?? 'unknown'}.`
                  : `Document "${doc.title}" (${doc.category}) expires on ${doc.expiresAt?.toISOString().slice(0, 10) ?? 'unknown'}.`,
              },
              tx,
            );
            if (alertRes.deduplicated) {
              orgDedup++;
            } else {
              orgRaised++;
            }
            if (doc.expiryAlertedAt == null) {
              await tx.document.update({
                where: { id: doc.id },
                data: { expiryAlertedAt: now },
              });
            }
          }

          return { orgRaised, orgDedup };
        });

        alertsRaised += outcome.orgRaised;
        alertsDeduplicated += outcome.orgDedup;
      },
    );

    return { organizationsScanned, alertsRaised, alertsDeduplicated };
  }

  /**
   * Deletes expired report export objects from S3/MinIO per active tenant under FORCE RLS (AUDIT-NEW-08).
   */
  async purgeExpiredReportExports(
    now = new Date(),
    targetOrganizationIds?: readonly string[],
  ): Promise<PurgeExpiredExportsOutcome> {
    if (!this.reportExportJobsService) {
      return { organizationsScanned: 0, purgedArtifacts: 0 };
    }

    let purgedArtifacts = 0;
    const organizationsScanned = await this.forEachActiveOrganization(
      targetOrganizationIds,
      async (organizationId) => {
        const purged = await this.reportExportJobsService!.purgeExpiredArtifacts(
          organizationId,
          now,
        );
        purgedArtifacts += purged;
      },
    );

    return { organizationsScanned, purgedArtifacts };
  }

  /**
   * Replays pending failed-dispatch and critical audit_outbox entries cleanly per tenant under FORCE RLS.
   */
  async drainAuditOutbox(
    targetOrganizationIds?: readonly string[],
  ): Promise<DrainAuditOutboxOutcome> {
    let delivered = 0;
    let failed = 0;
    let deduplicated = 0;
    const organizationsScanned = await this.forEachActiveOrganization(
      targetOrganizationIds,
      async (organizationId) => {
        const res = await this.auditService.drainOutboxForOrganization(organizationId);
        delivered += res.delivered;
        failed += res.failed;
        deduplicated += res.deduplicated;
      },
    );
    return { organizationsScanned, delivered, failed, deduplicated };
  }
}
