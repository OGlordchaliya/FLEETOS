import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  GeofenceEventType as PrismaGeofenceEventType,
  GeofenceShapeType as PrismaGeofenceShapeType,
  GeofenceZoneType as PrismaGeofenceZoneType,
  Prisma,
} from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  GeofenceEventType,
  GeofenceEventView,
  GeofencePoint,
  GeofenceShapeType,
  GeofenceView,
  GeofenceZoneType,
} from '@fleetos/shared-types';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { AssignGeofenceVehiclesDto, CreateGeofenceDto } from './dto/geofence.dto';
import { isPointInsideGeofence } from './geofence-geometry';

@Injectable()
export class GeofencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alertsService: AlertsService,
    private readonly auditService: AuditService,
  ) {}

  async list(auth: AuthContext): Promise<GeofenceView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.geofence.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
        include: { vehicles: { select: { vehicleId: true } } },
      });
      return rows.map((r) => this.toView(r));
    });
  }

  async create(auth: AuthContext, dto: CreateGeofenceDto): Promise<GeofenceView> {
    if (dto.shapeType === GeofenceShapeType.CIRCLE) {
      if (
        dto.centerLat === undefined ||
        dto.centerLng === undefined ||
        dto.radiusMeters === undefined
      ) {
        throw new BadRequestException('Circle geofence requires centerLat, centerLng, and radiusMeters.');
      }
    } else if (!dto.polygonPoints || dto.polygonPoints.length < 3) {
      throw new BadRequestException('Polygon geofence requires at least 3 points.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const created = await tx.geofence.create({
        data: {
          organizationId: auth.organizationId,
          name: dto.name.trim(),
          zoneType: dto.zoneType as unknown as PrismaGeofenceZoneType,
          shapeType: dto.shapeType as unknown as PrismaGeofenceShapeType,
          centerLat: dto.centerLat ?? null,
          centerLng: dto.centerLng ?? null,
          radiusMeters: dto.radiusMeters ?? null,
          polygonJson: dto.polygonPoints
            ? (dto.polygonPoints as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          isEnabled: dto.isEnabled ?? true,
        },
        include: { vehicles: { select: { vehicleId: true } } },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GEOFENCE_CREATED',
          resourceType: 'Geofence',
          resourceId: created.id,
        },
        tx,
      );

      return this.toView(created);
    });
  }

  async assignVehicles(
    auth: AuthContext,
    geofenceId: string,
    dto: AssignGeofenceVehiclesDto,
  ): Promise<{ assignedCount: number }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const geofence = await tx.geofence.findFirst({
        where: { id: geofenceId, organizationId: auth.organizationId },
      });
      if (!geofence) throw new NotFoundException('Geofence not found.');

      const validVehicles = await tx.vehicle.findMany({
        where: {
          organizationId: auth.organizationId,
          id: { in: dto.vehicleIds },
          archivedAt: null,
        },
        select: { id: true },
      });

      for (const v of validVehicles) {
        await tx.geofenceVehicle.upsert({
          where: { geofenceId_vehicleId: { geofenceId: geofence.id, vehicleId: v.id } },
          update: {},
          create: {
            organizationId: auth.organizationId,
            geofenceId: geofence.id,
            vehicleId: v.id,
            lastInside: false,
          },
        });
      }

      return { assignedCount: validVehicles.length };
    });
  }

  async listEvents(auth: AuthContext, limit = 50): Promise<GeofenceEventView[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.geofenceEvent.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { occurredAt: 'desc' },
        take: safeLimit,
        include: { geofence: { select: { name: true } } },
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        geofenceId: row.geofenceId,
        geofenceName: row.geofence.name,
        vehicleId: row.vehicleId,
        eventType: row.eventType as unknown as GeofenceEventType,
        occurredAt: row.occurredAt.toISOString(),
      }));
    });
  }

  async remove(auth: AuthContext, geofenceId: string): Promise<{ deleted: boolean }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.geofence.findFirst({
        where: { id: geofenceId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Geofence not found.');

      await tx.geofence.delete({ where: { id: existing.id } });
      return { deleted: true };
    });
  }

  /**
   * Evaluates a vehicle's GPS coordinates against enabled assigned geofences.
   * Only emits ENTER/EXIT events on state transitions (prevents duplicate alerts).
   */
  async evaluateTelemetryPoint(
    organizationId: string,
    vehicleId: string,
    point: GeofencePoint,
    occurredAt: Date,
  ): Promise<GeofenceEventType[]> {
    const triggered: Array<{
      geofenceId: string;
      geofenceName: string;
      eventType: GeofenceEventType;
    }> = [];

    await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      const assignments = await tx.geofenceVehicle.findMany({
        where: {
          organizationId,
          vehicleId,
          geofence: { isEnabled: true },
        },
        include: { geofence: true },
      });

      for (const assignment of assignments) {
        const gf = assignment.geofence;
        const inside = isPointInsideGeofence(point, {
          shapeType: gf.shapeType as unknown as GeofenceShapeType,
          centerLat: gf.centerLat,
          centerLng: gf.centerLng,
          radiusMeters: gf.radiusMeters,
          polygonPoints: Array.isArray(gf.polygonJson)
            ? (gf.polygonJson as unknown as GeofencePoint[])
            : null,
        });

        if (inside === assignment.lastInside) continue;

        const eventType = inside ? GeofenceEventType.ENTER : GeofenceEventType.EXIT;

        await tx.geofenceVehicle.update({
          where: { geofenceId_vehicleId: { geofenceId: gf.id, vehicleId } },
          data: { lastInside: inside },
        });

        await tx.geofenceEvent.create({
          data: {
            organizationId,
            geofenceId: gf.id,
            vehicleId,
            eventType: eventType as unknown as PrismaGeofenceEventType,
            occurredAt,
          },
        });

        triggered.push({ geofenceId: gf.id, geofenceName: gf.name, eventType });
      }
    });

    for (const ev of triggered) {
      await this.alertsService.createOrDeduplicate({
        organizationId,
        vehicleId,
        type:
          ev.eventType === GeofenceEventType.ENTER
            ? AlertType.GEOFENCE_ENTER
            : AlertType.GEOFENCE_EXIT,
        priority: AlertPriority.MEDIUM,
        dedupKey: `geofence:${ev.geofenceId}:${vehicleId}:${ev.eventType}:${occurredAt.toISOString().slice(0, 16)}`,
        description: `Vehicle ${ev.eventType === GeofenceEventType.ENTER ? 'entered' : 'exited'} geofence "${ev.geofenceName}".`,
      });
    }

    return triggered.map((t) => t.eventType);
  }

  private toView(row: {
    id: string;
    organizationId: string;
    name: string;
    zoneType: PrismaGeofenceZoneType;
    shapeType: PrismaGeofenceShapeType;
    centerLat: number | null;
    centerLng: number | null;
    radiusMeters: number | null;
    polygonJson: Prisma.JsonValue | null;
    isEnabled: boolean;
    createdAt: Date;
    vehicles: Array<{ vehicleId: string }>;
  }): GeofenceView {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      zoneType: row.zoneType as unknown as GeofenceZoneType,
      shapeType: row.shapeType as unknown as GeofenceShapeType,
      centerLat: row.centerLat,
      centerLng: row.centerLng,
      radiusMeters: row.radiusMeters,
      polygonPoints: Array.isArray(row.polygonJson)
        ? (row.polygonJson as unknown as GeofencePoint[])
        : null,
      isEnabled: row.isEnabled,
      assignedVehicleIds: row.vehicles.map((v) => v.vehicleId),
      createdAt: row.createdAt.toISOString(),
    };
  }
}
