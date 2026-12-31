import { ForbiddenException, Injectable } from '@nestjs/common';
import { TripStatus, VehicleStatus } from '@prisma/client';
import {
  type AiCitation,
  type AuthContext,
  PermissionCode,
} from '@fleetos/shared-types';
import { PrismaService } from '../prisma/prisma.service';

export interface AiToolExecutionResult {
  toolName: string;
  intent: string;
  summaryText: string;
  dataSource: 'DATABASE_RECORD' | 'ESTIMATE';
  dataFreshness: 'LIVE_DB' | 'NO_DATA';
  citations: AiCitation[];
  metrics: Record<string, string | number | boolean>;
  queriedAt: string;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  requiredPermission: PermissionCode;
  parameters: Record<string, unknown>;
}

/**
 * Allowlisted, strictly read-only, tenant-scoped & RBAC-checked tool registry for FleetOS AI.
 * The LLM cannot invent SQL, pick another organization, or bypass permission checks.
 */
@Injectable()
export class AiToolRegistry {
  constructor(private readonly prisma: PrismaService) {}

  getDefinitions(): readonly AiToolDefinition[] {
    return [
      {
        name: 'get_inactive_vehicles',
        description: 'List vehicles currently in INACTIVE status in the authenticated organization.',
        requiredPermission: PermissionCode.VEHICLES_READ,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'get_maintenance_due',
        description: 'List active maintenance schedules due within the next 14 days.',
        requiredPermission: PermissionCode.MAINTENANCE_READ,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'get_delayed_trips',
        description: 'List trips currently marked DELAYED in the authenticated organization.',
        requiredPermission: PermissionCode.TRIPS_READ,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'get_expiring_documents',
        description: 'List compliance documents expiring within the next 30 days.',
        requiredPermission: PermissionCode.DOCUMENTS_READ,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'get_fuel_monthly_comparison',
        description: 'Compare current month vs previous month fuel expenditure and volume.',
        requiredPermission: PermissionCode.FUEL_READ,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
    ];
  }

  private assertPermission(auth: AuthContext, permission: PermissionCode): void {
    if (!auth.permissions.includes(permission)) {
      throw new ForbiddenException(
        `AI query denied: missing required permission "${permission}".`,
      );
    }
  }

  async executeTool(auth: AuthContext, toolName: string): Promise<AiToolExecutionResult> {
    const queriedAt = new Date().toISOString();

    switch (toolName) {
      case 'get_inactive_vehicles': {
        this.assertPermission(auth, PermissionCode.VEHICLES_READ);
        const vehicles = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
          tx.vehicle.findMany({
            where: { organizationId: auth.organizationId, status: VehicleStatus.INACTIVE },
            select: { id: true, registrationNumber: true, name: true },
            take: 25,
          }),
        );
        return {
          toolName,
          intent: 'INACTIVE_VEHICLES',
          dataSource: 'DATABASE_RECORD',
          dataFreshness: vehicles.length > 0 ? 'LIVE_DB' : 'NO_DATA',
          summaryText:
            vehicles.length === 0
              ? 'There are currently 0 inactive vehicles in your organization.'
              : `Found ${vehicles.length} inactive vehicle(s): ${vehicles.map((v) => `${v.registrationNumber} (${v.name})`).join(', ')}.`,
          citations: [{ label: 'Vehicle registry', entityType: 'Vehicle', count: vehicles.length, toolName, queriedAt }],
          metrics: { inactiveVehicleCount: vehicles.length },
          queriedAt,
        };
      }

      case 'get_maintenance_due': {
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
          toolName,
          intent: 'MAINTENANCE_DUE',
          dataSource: 'DATABASE_RECORD',
          dataFreshness: schedules.length > 0 ? 'LIVE_DB' : 'NO_DATA',
          summaryText:
            schedules.length === 0
              ? 'No active maintenance schedules are due within the next 14 days.'
              : `${schedules.length} maintenance schedule(s) are due within 14 days: ${schedules.map((s) => `${s.vehicle.registrationNumber} — ${s.title}`).join('; ')}.`,
          citations: [
            {
              label: 'Active maintenance schedules (next 14 days)',
              entityType: 'MaintenanceSchedule',
              count: schedules.length,
              toolName,
              queriedAt,
            },
          ],
          metrics: { maintenanceDueCount: schedules.length },
          queriedAt,
        };
      }

      case 'get_delayed_trips': {
        this.assertPermission(auth, PermissionCode.TRIPS_READ);
        const delayed = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
          tx.trip.findMany({
            where: { organizationId: auth.organizationId, status: TripStatus.DELAYED },
            include: { vehicle: { select: { registrationNumber: true } } },
            take: 25,
          }),
        );
        return {
          toolName,
          intent: 'DELAYED_TRIPS',
          dataSource: 'DATABASE_RECORD',
          dataFreshness: delayed.length > 0 ? 'LIVE_DB' : 'NO_DATA',
          summaryText:
            delayed.length === 0
              ? 'There are currently 0 delayed trips in your organization.'
              : `${delayed.length} delayed trip(s): ${delayed.map((t) => `${t.vehicle?.registrationNumber ?? 'Unassigned Vehicle'} (${t.origin} -> ${t.destination})`).join('; ')}.`,
          citations: [{ label: 'Delayed trips', entityType: 'Trip', count: delayed.length, toolName, queriedAt }],
          metrics: { delayedTripCount: delayed.length },
          queriedAt,
        };
      }

      case 'get_expiring_documents': {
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
          toolName,
          intent: 'EXPIRING_DOCUMENTS',
          dataSource: 'DATABASE_RECORD',
          dataFreshness: docs.length > 0 ? 'LIVE_DB' : 'NO_DATA',
          summaryText:
            docs.length === 0
              ? 'No compliance documents are expiring within the next 30 days.'
              : `${docs.length} document(s) expiring within 30 days: ${docs.map((d) => `${d.title} (${d.category}, ${d.expiresAt?.toISOString().slice(0, 10)})`).join('; ')}.`,
          citations: [{ label: 'Document expiry check (30d)', entityType: 'Document', count: docs.length, toolName, queriedAt }],
          metrics: { expiringDocumentCount: docs.length },
          queriedAt,
        };
      }

      case 'get_fuel_monthly_comparison': {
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
        const currLiters = Number((curr._sum.liters ?? 0).toFixed(2));
        const prevLiters = Number((prev._sum.liters ?? 0).toFixed(2));

        return {
          toolName,
          intent: 'FUEL_MONTHLY_COMPARISON',
          dataSource: estCount > 0 ? 'ESTIMATE' : 'DATABASE_RECORD',
          dataFreshness: currLiters > 0 || prevLiters > 0 ? 'LIVE_DB' : 'NO_DATA',
          summaryText: `Current month fuel spend: ${currCost} (${currLiters} L) vs previous month: ${prevCost} (${prevLiters} L).`,
          citations: [
            {
              label: 'Monthly fuel aggregation',
              entityType: 'FuelRecord',
              period: `${startPrev.toISOString().slice(0, 7)} vs ${startCurrent.toISOString().slice(0, 7)}`,
              toolName,
              queriedAt,
            },
          ],
          metrics: { currCost, prevCost, currLiters, prevLiters, containsEstimated: estCount > 0 },
          queriedAt,
        };
      }

      default:
        throw new ForbiddenException(`Tool "${toolName}" is not in the FleetOS AI allowlist.`);
    }
  }
}
