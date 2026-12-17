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
import {
  AssignGeofenceVehiclesDto,
  CreateGeofenceDto,
  UpdateGeofenceDto,
} from './dto/geofence.dto';
import { isPointInsideGeofence } from './geofence-geometry';

interface EvaluatedGeofenceRow {
  geofence_id: string;
  geofence_name: string;
  last_inside: boolean;
  is_inside: boolean;
}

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
    const validated = this.validateShapeGeometry({
      shapeType: dto.shapeType,
      centerLat: dto.centerLat ?? null,
      centerLng: dto.centerLng ?? null,
      radiusMeters: dto.radiusMeters ?? null,
      polygonPoints: dto.polygonPoints ?? null,
    });

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const created = await tx.geofence.create({
        data: {
          organizationId: auth.organizationId,
          name: dto.name.trim(),
          zoneType: dto.zoneType as unknown as PrismaGeofenceZoneType,
          shapeType: validated.shapeType as unknown as PrismaGeofenceShapeType,
          centerLat: validated.centerLat,
          centerLng: validated.centerLng,
          radiusMeters: validated.radiusMeters,
          polygonJson: validated.polygonPoints
            ? (validated.polygonPoints as unknown as Prisma.InputJsonValue)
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

  async update(
    auth: AuthContext,
    geofenceId: string,
    dto: UpdateGeofenceDto,
  ): Promise<GeofenceView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.geofence.findFirst({
        where: { id: geofenceId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Geofence not found.');

      const nextShapeType =
        dto.shapeType ?? (existing.shapeType as unknown as GeofenceShapeType);

      const validated = this.validateShapeGeometry({
        shapeType: nextShapeType,
        centerLat: dto.centerLat !== undefined ? dto.centerLat : existing.centerLat,
        centerLng: dto.centerLng !== undefined ? dto.centerLng : existing.centerLng,
        radiusMeters:
          dto.radiusMeters !== undefined ? dto.radiusMeters : existing.radiusMeters,
        polygonPoints:
          dto.polygonPoints !== undefined
            ? dto.polygonPoints
            : Array.isArray(existing.polygonJson)
              ? (existing.polygonJson as unknown as GeofencePoint[])
              : null,
      });

      const updated = await tx.geofence.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.zoneType !== undefined
            ? { zoneType: dto.zoneType as unknown as PrismaGeofenceZoneType }
            : {}),
          shapeType: validated.shapeType as unknown as PrismaGeofenceShapeType,
          centerLat: validated.centerLat,
          centerLng: validated.centerLng,
          radiusMeters: validated.radiusMeters,
          polygonJson: validated.polygonPoints
            ? (validated.polygonPoints as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
        },
        include: { vehicles: { select: { vehicleId: true } } },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GEOFENCE_UPDATED',
          resourceType: 'Geofence',
          resourceId: updated.id,
        },
        tx,
      );

      return this.toView(updated);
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
   * Uses PostGIS geodesic/polygon spatial operators with FOR UPDATE row locks in PostgreSQL
   * to prevent duplicate state-transition events across concurrent pings.
   */
  async evaluateTelemetryPoint(
    organizationId: string,
    vehicleId: string,
    point: GeofencePoint,
    occurredAt: Date,
  ): Promise<GeofenceEventType[]> {
    if (
      !Number.isFinite(point.lat) ||
      !Number.isFinite(point.lng) ||
      point.lat < -90 ||
      point.lat > 90 ||
      point.lng < -180 ||
      point.lng > 180
    ) {
      return [];
    }

    const triggered: Array<{
      geofenceId: string;
      geofenceName: string;
      eventType: GeofenceEventType;
    }> = [];

    await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      let evaluated: EvaluatedGeofenceRow[];

      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function') {
        evaluated = await tx.$queryRaw<EvaluatedGeofenceRow[]>`
          SELECT
            g."id" AS geofence_id,
            g."name" AS geofence_name,
            gv."last_inside" AS last_inside,
            CASE
              WHEN g."shape_type" = 'CIRCLE' AND g."center_geom" IS NOT NULL AND g."radius_meters" IS NOT NULL THEN
                public.ST_DWithin(
                  public.ST_SetSRID(public.ST_MakePoint(${point.lng}::double precision, ${point.lat}::double precision), 4326)::public.geography,
                  g."center_geom"::public.geography,
                  g."radius_meters"
                )
              WHEN g."boundary_geom" IS NOT NULL THEN
                public.ST_Covers(
                  g."boundary_geom",
                  public.ST_SetSRID(public.ST_MakePoint(${point.lng}::double precision, ${point.lat}::double precision), 4326)
                )
              ELSE FALSE
            END AS is_inside
          FROM "public"."geofence_vehicles" gv
          INNER JOIN "public"."geofences" g ON g."id" = gv."geofence_id"
          WHERE gv."organization_id" = ${organizationId}::uuid
            AND gv."vehicle_id" = ${vehicleId}::uuid
            AND g."is_enabled" = TRUE
          FOR UPDATE OF gv
        `;
      } else {
        const assignments = await tx.geofenceVehicle.findMany({
          where: {
            organizationId,
            vehicleId,
            geofence: { isEnabled: true },
          },
          include: { geofence: true },
        });
        evaluated = assignments.map((assignment) => {
          const gf = assignment.geofence;
          return {
            geofence_id: gf.id,
            geofence_name: gf.name,
            last_inside: assignment.lastInside,
            is_inside: isPointInsideGeofence(point, {
              shapeType: gf.shapeType as unknown as GeofenceShapeType,
              centerLat: gf.centerLat,
              centerLng: gf.centerLng,
              radiusMeters: gf.radiusMeters,
              polygonPoints: Array.isArray(gf.polygonJson)
                ? (gf.polygonJson as unknown as GeofencePoint[])
                : null,
            }),
          };
        });
      }

      for (const row of evaluated) {
        if (row.is_inside === row.last_inside) continue;

        const eventType = row.is_inside ? GeofenceEventType.ENTER : GeofenceEventType.EXIT;

        await tx.geofenceVehicle.update({
          where: { geofenceId_vehicleId: { geofenceId: row.geofence_id, vehicleId } },
          data: { lastInside: row.is_inside },
        });

        await tx.geofenceEvent.create({
          data: {
            organizationId,
            geofenceId: row.geofence_id,
            vehicleId,
            eventType: eventType as unknown as PrismaGeofenceEventType,
            occurredAt,
          },
        });

        triggered.push({
          geofenceId: row.geofence_id,
          geofenceName: row.geofence_name,
          eventType,
        });

        // Commit geofence alert atomically inside the same tenant transaction (AUDIT-NEW-17).
        await this.alertsService.createOrDeduplicate(
          {
            organizationId,
            vehicleId,
            type:
              eventType === GeofenceEventType.ENTER
                ? AlertType.GEOFENCE_ENTER
                : AlertType.GEOFENCE_EXIT,
            priority: AlertPriority.MEDIUM,
            dedupKey: `geofence:${row.geofence_id}:${vehicleId}:${eventType}:${occurredAt.toISOString().slice(0, 16)}`,
            description: `Vehicle ${eventType === GeofenceEventType.ENTER ? 'entered' : 'exited'} geofence "${row.geofence_name}".`,
          },
          tx,
        );
      }
    });

    return triggered.map((t) => t.eventType);
  }

  private validateShapeGeometry(input: {
    shapeType: GeofenceShapeType;
    centerLat: number | null;
    centerLng: number | null;
    radiusMeters: number | null;
    polygonPoints: readonly GeofencePoint[] | null;
  }): {
    shapeType: GeofenceShapeType;
    centerLat: number | null;
    centerLng: number | null;
    radiusMeters: number | null;
    polygonPoints: GeofencePoint[] | null;
  } {
    if (input.shapeType === GeofenceShapeType.CIRCLE) {
      if (
        input.centerLat === null ||
        input.centerLng === null ||
        input.radiusMeters === null ||
        !Number.isFinite(input.centerLat) ||
        !Number.isFinite(input.centerLng) ||
        !Number.isFinite(input.radiusMeters) ||
        input.radiusMeters < 10
      ) {
        throw new BadRequestException(
          'Circle geofence requires valid centerLat, centerLng, and radiusMeters (>= 10m).',
        );
      }
      return {
        shapeType: GeofenceShapeType.CIRCLE,
        centerLat: input.centerLat,
        centerLng: input.centerLng,
        radiusMeters: input.radiusMeters,
        polygonPoints: null,
      };
    }

    const pts = input.polygonPoints ?? [];
    if (pts.length < 3) {
      throw new BadRequestException('Polygon geofence requires at least 3 vertices.');
    }

    const normalized: GeofencePoint[] = [];
    const distinctKeys = new Set<string>();
    for (const pt of pts) {
      if (
        !Number.isFinite(pt.lat) ||
        !Number.isFinite(pt.lng) ||
        pt.lat < -90 ||
        pt.lat > 90 ||
        pt.lng < -180 ||
        pt.lng > 180
      ) {
        throw new BadRequestException('Polygon vertex coordinates must lie within WGS 84 bounds.');
      }
      normalized.push({ lat: pt.lat, lng: pt.lng });
      distinctKeys.add(`${pt.lat.toFixed(6)},${pt.lng.toFixed(6)}`);
    }

    if (distinctKeys.size < 3) {
      throw new BadRequestException('Polygon geofence must contain at least 3 distinct vertices.');
    }

    return {
      shapeType: GeofenceShapeType.POLYGON,
      centerLat: null,
      centerLng: null,
      radiusMeters: null,
      polygonPoints: normalized,
    };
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
