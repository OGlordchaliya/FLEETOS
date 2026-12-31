import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  AlertPriority as PrismaAlertPriority,
  AlertStatus as PrismaAlertStatus,
  AlertType as PrismaAlertType,
  MembershipStatus,
  Prisma,
} from '@prisma/client';
import {
  AlertPriority,
  AlertStatus,
  AlertType,
  AlertView,
  AuthContext,
  PermissionCode,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { MailerService } from '../notifications/mailer.service';
import { meetsMinimumPriority } from '../notifications/notification-preferences.service';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';

export interface RaiseAlertInput {
  organizationId: string;
  vehicleId?: string | null;
  driverId?: string | null;
  tripId?: string | null;
  type: AlertType;
  priority: AlertPriority;
  dedupKey?: string;
  description: string;
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly mailerService?: MailerService,
  ) {}

  async listAlerts(auth: AuthContext, statusFilter?: AlertStatus): Promise<AlertView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      let driverFilter: Prisma.AlertWhereInput = {};
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.ALERTS_MANAGE)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId) return [];
        driverFilter = {
          OR: [
            { driverId: scope.driverId },
            ...(scope.assignedVehicleIds.length > 0
              ? [{ vehicleId: { in: scope.assignedVehicleIds } }]
              : []),
          ],
        };
      }

      const rows = await tx.alert.findMany({
        where: {
          organizationId: auth.organizationId,
          ...driverFilter,
          ...(statusFilter ? { status: statusFilter as unknown as PrismaAlertStatus } : {}),
        },
        orderBy: { triggeredAt: 'desc' },
        take: 100,
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        tripId: row.tripId,
        type: row.type as unknown as AlertType,
        priority: row.priority as unknown as AlertPriority,
        status: row.status as unknown as AlertStatus,
        description: row.description,
        triggeredAt: row.triggeredAt.toISOString(),
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
      }));
    });
  }

  /**
   * Creates an alert only if no open/acknowledged alert with the same dedupKey exists for this tenant.
   * Accepts an optional caller tenant transaction so multi-table state changes (e.g. offline sweepers) commit atomically.
   */
  async createOrDeduplicate(
    input: RaiseAlertInput,
    tx?: Prisma.TransactionClient,
  ): Promise<{ id: string; deduplicated: boolean }> {
    const run = async (client: Prisma.TransactionClient) => {
      if (input.dedupKey) {
        // Serialize concurrent deduplication checks per (organizationId, dedupKey) inside PostgreSQL without DDL migration.
        if (typeof (client as { $executeRaw?: unknown }).$executeRaw === 'function') {
          await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.organizationId}:${input.dedupKey}`}, 0))`;
        }
        const activeDuplicate = await client.alert.findFirst({
          where: {
            organizationId: input.organizationId,
            dedupKey: input.dedupKey,
            status: { in: [PrismaAlertStatus.OPEN, PrismaAlertStatus.ACKNOWLEDGED] },
          },
          select: { id: true },
        });
        if (activeDuplicate) {
          return { id: activeDuplicate.id, deduplicated: true };
        }
      }

      const created = await client.alert.create({
        data: {
          organizationId: input.organizationId,
          vehicleId: input.vehicleId ?? null,
          driverId: input.driverId ?? null,
          tripId: input.tripId ?? null,
          type: input.type as unknown as PrismaAlertType,
          priority: input.priority as unknown as PrismaAlertPriority,
          dedupKey: input.dedupKey ?? null,
          description: input.description,
        },
        select: { id: true },
      });

      return { id: created.id, deduplicated: false };
    };

    if (tx) {
      return run(tx);
    }
    const outcome = await this.prisma.runInTenantTransaction(input.organizationId, run);
    if (!outcome.deduplicated && this.mailerService?.isConfigured()) {
      void this.dispatchAlertEmails(input, outcome.id).catch((err) => {
        this.logger.warn(
          `Alert email dispatch skipped for org=${input.organizationId}: ${sanitizeConnectionErrorMessage(err)}`,
        );
      });
    }
    return outcome;
  }

  /**
   * Dispatches alert notifications strictly to authorized active tenant recipients whose saved
   * NotificationPreference enables email and meets the configured minimum priority threshold (AUDIT-NEW-07).
   */
  async dispatchAlertEmails(input: RaiseAlertInput, alertId: string): Promise<number> {
    if (!this.mailerService?.isConfigured()) return 0;

    const recipients = await this.prisma.runInTenantTransaction(input.organizationId, async (tx) => {
      const members = await tx.organizationMembership.findMany({
        where: {
          organizationId: input.organizationId,
          status: MembershipStatus.ACTIVE,
          role: {
            permissions: {
              some: { permission: { code: PermissionCode.ALERTS_READ } },
            },
          },
        },
        select: {
          userId: true,
          user: { select: { email: true } },
        },
        take: 100,
      });
      if (members.length === 0) return [];

      const prefs = await tx.notificationPreference.findMany({
        where: {
          organizationId: input.organizationId,
          userId: { in: members.map((m) => m.userId) },
        },
      });
      const prefByUser = new Map(prefs.map((p) => [p.userId, p]));

      return members
        .filter((member) => {
          const pref = prefByUser.get(member.userId);
          const emailEnabled = pref?.emailEnabled ?? true;
          const minPriority = (pref?.minPriority as unknown as AlertPriority | undefined) ?? AlertPriority.MEDIUM;
          return emailEnabled && meetsMinimumPriority(input.priority, minPriority);
        })
        .map((member) => member.user.email);
    });

    let sentCount = 0;
    for (const email of recipients) {
      const res = await this.mailerService.sendTransactionalEmail({
        to: email,
        subject: `[FleetOS ${input.priority}] ${input.type}`,
        textBody: `Alert ID: ${alertId}\nType: ${input.type}\nPriority: ${input.priority}\n\n${input.description}`,
      });
      if (res.sent) sentCount += 1;
    }
    return sentCount;
  }

  async resolveAlert(auth: AuthContext, alertId: string): Promise<AlertView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.alert.findFirst({
        where: { id: alertId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Alert not found.');

      const updated = await tx.alert.update({
        where: { id: existing.id },
        data: {
          status: PrismaAlertStatus.RESOLVED,
          resolvedAt: new Date(),
          resolvedById: auth.userId,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ALERT_RESOLVED',
          resourceType: 'Alert',
          resourceId: existing.id,
        },
        tx,
      );

      return {
        id: updated.id,
        organizationId: updated.organizationId,
        vehicleId: updated.vehicleId,
        driverId: updated.driverId,
        tripId: updated.tripId,
        type: updated.type as unknown as AlertType,
        priority: updated.priority as unknown as AlertPriority,
        status: updated.status as unknown as AlertStatus,
        description: updated.description,
        triggeredAt: updated.triggeredAt.toISOString(),
        resolvedAt: updated.resolvedAt?.toISOString() ?? null,
      };
    });
  }
}
