import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AlertPriority as PrismaAlertPriority,
  AlertStatus as PrismaAlertStatus,
  AlertType as PrismaAlertType,
  Prisma,
} from '@prisma/client';
import {
  AlertPriority,
  AlertStatus,
  AlertType,
  AlertView,
  AuthContext,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listAlerts(auth: AuthContext, statusFilter?: AlertStatus): Promise<AlertView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.alert.findMany({
        where: {
          organizationId: auth.organizationId,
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
    return this.prisma.runInTenantTransaction(input.organizationId, run);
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
