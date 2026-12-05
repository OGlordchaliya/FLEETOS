import { ForbiddenException, Injectable } from '@nestjs/common';
import { TripStatus, VehicleStatus } from '@prisma/client';
import {
  AiQueryResponse,
  AuthContext,
  PermissionCode,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AiAssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Executes controlled, RBAC-scoped fleet queries without raw SQL or unconfirmed write actions.
   */
  async answerQuery(auth: AuthContext, rawQuestion: string): Promise<AiQueryResponse> {
    const entitlements = await this.entitlementService.getEntitlements(auth.organizationId);
    if (!entitlements.limits.aiAssistantEnabled) {
      throw new ForbiddenException('AI Fleet Assistant is not enabled on your subscription plan.');
    }

    const q = rawQuestion.trim().toLowerCase();
    const generatedAt = new Date().toISOString();

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AI_ASSISTANT_QUERY',
      resourceType: 'AiAssistant',
      metadata: { questionLength: q.length },
    });

    if (q.includes('inactive') || q.includes('idle')) {
      this.assertPermission(auth, PermissionCode.VEHICLES_READ);
      const vehicles = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.vehicle.findMany({
          where: { organizationId: auth.organizationId, status: VehicleStatus.INACTIVE },
          select: { id: true, registrationNumber: true, name: true },
          take: 25,
        }),
      );
      return {
        intent: 'INACTIVE_VEHICLES',
        dataSource: 'DATABASE_RECORD',
        requiresClarification: false,
        answer:
          vehicles.length === 0
            ? 'There are currently 0 inactive vehicles in your organization.'
            : `Found ${vehicles.length} inactive vehicle(s): ${vehicles.map((v) => `${v.registrationNumber} (${v.name})`).join(', ')}.`,
        citations: [{ label: 'Vehicle registry', entityType: 'Vehicle', count: vehicles.length }],
        generatedAt,
      };
    }

    if (q.includes('maintenance') || q.includes('service')) {
      this.assertPermission(auth, PermissionCode.MAINTENANCE_READ);
      const now = new Date();
      const schedules = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.maintenanceSchedule.findMany({
          where: {
            organizationId: auth.organizationId,
            isActive: true,
            nextDueDate: { lte: new Date(now.getTime() + 14 * 86400 * 1000) },
          },
          include: { vehicle: { select: { registrationNumber: true } } },
          take: 25,
        }),
      );
      return {
        intent: 'MAINTENANCE_DUE',
        dataSource: 'DATABASE_RECORD',
        requiresClarification: false,
        answer:
          schedules.length === 0
            ? 'No active maintenance schedules are due within the next 14 days.'
            : `${schedules.length} maintenance schedule(s) are due within 14 days: ${schedules.map((s) => `${s.vehicle.registrationNumber} — ${s.title}`).join('; ')}.`,
        citations: [
          {
            label: 'Active maintenance schedules (next 14 days)',
            entityType: 'MaintenanceSchedule',
            count: schedules.length,
          },
        ],
        generatedAt,
      };
    }

    if (q.includes('delayed') || q.includes('trip')) {
      this.assertPermission(auth, PermissionCode.TRIPS_READ);
      const delayed = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.trip.findMany({
          where: { organizationId: auth.organizationId, status: TripStatus.DELAYED },
          include: { vehicle: { select: { registrationNumber: true } } },
          take: 25,
        }),
      );
      return {
        intent: 'DELAYED_TRIPS',
        dataSource: 'DATABASE_RECORD',
        requiresClarification: false,
        answer:
          delayed.length === 0
            ? 'There are currently 0 delayed trips in your organization.'
            : `${delayed.length} delayed trip(s): ${delayed.map((t) => `${t.vehicle.registrationNumber} (${t.origin} -> ${t.destination})`).join('; ')}.`,
        citations: [{ label: 'Delayed trips', entityType: 'Trip', count: delayed.length }],
        generatedAt,
      };
    }

    if (q.includes('document') || q.includes('expir')) {
      this.assertPermission(auth, PermissionCode.DOCUMENTS_READ);
      const threshold = new Date(Date.now() + 30 * 86400 * 1000);
      const docs = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.document.findMany({
          where: {
            organizationId: auth.organizationId,
            expiresAt: { lte: threshold, not: null },
          },
          select: { title: true, category: true, expiresAt: true },
          take: 25,
        }),
      );
      return {
        intent: 'EXPIRING_DOCUMENTS',
        dataSource: 'DATABASE_RECORD',
        requiresClarification: false,
        answer:
          docs.length === 0
            ? 'No compliance documents are expiring within the next 30 days.'
            : `${docs.length} document(s) expiring within 30 days: ${docs.map((d) => `${d.title} (${d.category}, ${d.expiresAt?.toISOString().slice(0, 10)})`).join('; ')}.`,
        citations: [{ label: 'Document expiry check (30d)', entityType: 'Document', count: docs.length }],
        generatedAt,
      };
    }

    if (q.includes('fuel') || q.includes('expense') || q.includes('month')) {
      this.assertPermission(auth, PermissionCode.FUEL_READ);
      const now = new Date();
      const startCurrent = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const startPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));

      const [curr, prev, estCount] = await this.prisma.runInTenantTransaction(
        auth.organizationId,
        (tx) =>
          Promise.all([
            tx.fuelRecord.aggregate({
              where: { organizationId: auth.organizationId, recordedAt: { gte: startCurrent } },
              _sum: { costAmount: true, liters: true },
            }),
            tx.fuelRecord.aggregate({
              where: {
                organizationId: auth.organizationId,
                recordedAt: { gte: startPrev, lt: startCurrent },
              },
              _sum: { costAmount: true, liters: true },
            }),
            tx.fuelRecord.count({
              where: {
                organizationId: auth.organizationId,
                recordedAt: { gte: startPrev },
                isEstimated: true,
              },
            }),
          ]),
      );

      const currCost = Number((curr._sum.costAmount ?? 0).toFixed(2));
      const prevCost = Number((prev._sum.costAmount ?? 0).toFixed(2));

      return {
        intent: 'FUEL_MONTHLY_COMPARISON',
        dataSource: estCount > 0 ? 'ESTIMATE' : 'DATABASE_RECORD',
        requiresClarification: false,
        answer: `Current month fuel spend: ${currCost} (${Number((curr._sum.liters ?? 0).toFixed(2))} L) vs. previous month: ${prevCost} (${Number((prev._sum.liters ?? 0).toFixed(2))} L).${estCount > 0 ? ' Note: includes estimated fuel entries.' : ''}`,
        citations: [
          {
            label: 'Fuel records (current & previous month)',
            entityType: 'FuelRecord',
            period: `${startPrev.toISOString().slice(0, 10)} to ${now.toISOString().slice(0, 10)}`,
          },
        ],
        generatedAt,
      };
    }

    return {
      intent: 'AMBIGUOUS',
      dataSource: 'CLARIFICATION_REQUIRED',
      requiresClarification: true,
      clarifyingPrompt:
        'Please specify what you want to inspect: inactive vehicles, maintenance due, delayed trips, expiring documents, or monthly fuel expenses.',
      answer:
        'I can answer authorized questions about your organization’s vehicles, maintenance due, delayed trips, expiring documents, and fuel expenses. Could you clarify which metric you want?',
      citations: [],
      generatedAt,
    };
  }

  private assertPermission(auth: AuthContext, permission: PermissionCode): void {
    if (!auth.permissions.includes(permission)) {
      throw new ForbiddenException(
        `You lack permission (${permission}) to query this fleet domain via the AI Assistant.`,
      );
    }
  }
}
