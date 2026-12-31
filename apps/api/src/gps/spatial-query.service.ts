import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { VehicleStatus } from '@prisma/client';
import {
  ActiveTripSummary,
  classifyLocationStatus,
  DataOrigin,
  DeviceConnectionStatus,
  GeofenceSpatialVehiclesView,
  IngestProtocol,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  SpatialNearbyVehicleView,
  TelemetryDataSource,
  VehicleRoutePlaybackResponse,
} from '@fleetos/shared-types';
import type { AuthContext } from '@fleetos/shared-types';
import { PrismaService } from '../prisma/prisma.service';
import type {
  NearbySpatialQueryDto,
  VehiclePlaybackQueryDto,
  ViewportSpatialQueryDto,
} from './dto/gps.dto';
import {
  computeDeviceConnectionStatus,
  normalizeSensorsRecord,
} from './telemetry-validator';

interface RawSpatialLocationRow {
  vehicle_id: string;
  registration_number: string;
  vehicle_name: string;
  vehicle_type: string;
  device_id: string;
  device_identifier: string;
  latitude: number;
  longitude: number;
  speed_kmh: number;
  heading: number | null;
  ignition_on: boolean | null;
  odometer_km: number | null;
  accuracy_meters: number | null;
  fuel_level_pct: number | null;
  sensors_json: unknown;
  ingest_protocol: string | null;
  data_source: string;
  is_simulated: boolean;
  recorded_at: Date;
  assigned_driver_name: string | null;
  active_trip_json: ActiveTripSummary | null;
  configured_device_count?: number;
  data_origin?: string | null;
  distance_meters?: number;
}

@Injectable()
export class SpatialQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async findVehiclesInViewport(
    auth: AuthContext,
    query: ViewportSpatialQueryDto,
  ): Promise<LiveVehicleTrackingView[]> {
    if (query.west >= query.east || query.south >= query.north) {
      throw new BadRequestException('Viewport bounds must satisfy west < east and south < north.');
    }

    const safeLimit = Math.min(Math.max(query.limit ?? 200, 1), 500);
    const now = new Date();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.$queryRaw<RawSpatialLocationRow[]>`
        SELECT
          v."id" AS vehicle_id,
          v."registration_number",
          v."name" AS vehicle_name,
          v."vehicle_type",
          vl."device_id",
          gd."device_identifier",
          vl."latitude",
          vl."longitude",
          vl."speed_kmh",
          vl."heading",
          vl."ignition_on",
          vl."odometer_km",
          vl."accuracy_meters",
          vl."fuel_level_pct",
          vl."sensors_json",
          vl."ingest_protocol",
          vl."data_source"::text AS data_source,
          vl."is_simulated",
          v."data_origin"::text AS data_origin,
          (
            SELECT COUNT(*)::int
            FROM "public"."gps_devices" gd2
            WHERE gd2."vehicle_id" = v."id"
          ) AS configured_device_count,
          vl."recorded_at",
          (
            SELECT d."full_name"
            FROM "public"."vehicle_assignments" va
            INNER JOIN "public"."drivers" d ON d."id" = va."driver_id"
            WHERE va."vehicle_id" = v."id"
              AND va."is_active" = TRUE
              AND d."archived_at" IS NULL
            ORDER BY va."assigned_at" DESC
            LIMIT 1
          ) AS assigned_driver_name,
          (
            SELECT json_build_object(
              'id', t."id",
              'status', t."status"::text,
              'origin', t."origin",
              'destination', t."destination"
            )
            FROM "public"."trips" t
            WHERE t."vehicle_id" = v."id"
              AND t."status" IN ('ASSIGNED', 'IN_PROGRESS', 'DELAYED')
            ORDER BY t."planned_departure" DESC
            LIMIT 1
          ) AS active_trip_json
        FROM "public"."vehicle_locations" vl
        INNER JOIN "public"."vehicles" v ON v."id" = vl."vehicle_id"
        INNER JOIN "public"."gps_devices" gd ON gd."id" = vl."device_id"
        WHERE vl."organization_id" = ${auth.organizationId}::uuid
          AND v."archived_at" IS NULL
          AND v."status" <> 'ARCHIVED'
          AND vl."geom" IS NOT NULL
          AND vl."geom" && public.ST_MakeEnvelope(${query.west}::double precision, ${query.south}::double precision, ${query.east}::double precision, ${query.north}::double precision, 4326)
          AND public.ST_Intersects(
            vl."geom",
            public.ST_MakeEnvelope(${query.west}::double precision, ${query.south}::double precision, ${query.east}::double precision, ${query.north}::double precision, 4326)
          )
        ORDER BY vl."recorded_at" DESC
        LIMIT ${safeLimit}
      `;

      return rows.map((row) => this.mapLocationRow(row, now));
    });
  }

  async findVehiclesNearby(
    auth: AuthContext,
    query: NearbySpatialQueryDto,
  ): Promise<SpatialNearbyVehicleView[]> {
    const safeLimit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const now = new Date();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.$queryRaw<RawSpatialLocationRow[]>`
        SELECT
          v."id" AS vehicle_id,
          v."registration_number",
          v."name" AS vehicle_name,
          v."vehicle_type",
          vl."device_id",
          gd."device_identifier",
          vl."latitude",
          vl."longitude",
          vl."speed_kmh",
          vl."heading",
          vl."ignition_on",
          vl."odometer_km",
          vl."accuracy_meters",
          vl."fuel_level_pct",
          vl."sensors_json",
          vl."ingest_protocol",
          vl."data_source"::text AS data_source,
          vl."is_simulated",
          v."data_origin"::text AS data_origin,
          (
            SELECT COUNT(*)::int
            FROM "public"."gps_devices" gd2
            WHERE gd2."vehicle_id" = v."id"
          ) AS configured_device_count,
          vl."recorded_at",
          (
            SELECT d."full_name"
            FROM "public"."vehicle_assignments" va
            INNER JOIN "public"."drivers" d ON d."id" = va."driver_id"
            WHERE va."vehicle_id" = v."id"
              AND va."is_active" = TRUE
              AND d."archived_at" IS NULL
            ORDER BY va."assigned_at" DESC
            LIMIT 1
          ) AS assigned_driver_name,
          (
            SELECT json_build_object(
              'id', t."id",
              'status', t."status"::text,
              'origin', t."origin",
              'destination', t."destination"
            )
            FROM "public"."trips" t
            WHERE t."vehicle_id" = v."id"
              AND t."status" IN ('ASSIGNED', 'IN_PROGRESS', 'DELAYED')
            ORDER BY t."planned_departure" DESC
            LIMIT 1
          ) AS active_trip_json,
          public.ST_Distance(
            vl."geom"::public.geography,
            public.ST_SetSRID(public.ST_MakePoint(${query.lng}::double precision, ${query.lat}::double precision), 4326)::public.geography
          ) AS distance_meters
        FROM "public"."vehicle_locations" vl
        INNER JOIN "public"."vehicles" v ON v."id" = vl."vehicle_id"
        INNER JOIN "public"."gps_devices" gd ON gd."id" = vl."device_id"
        WHERE vl."organization_id" = ${auth.organizationId}::uuid
          AND v."archived_at" IS NULL
          AND v."status" <> 'ARCHIVED'
          AND vl."geom" IS NOT NULL
          AND public.ST_DWithin(
            vl."geom"::public.geography,
            public.ST_SetSRID(public.ST_MakePoint(${query.lng}::double precision, ${query.lat}::double precision), 4326)::public.geography,
            ${query.radiusMeters}::double precision
          )
        ORDER BY distance_meters ASC
        LIMIT ${safeLimit}
      `;

      return rows.map((row) => ({
        vehicle: this.mapLocationRow(row, now),
        distanceMeters: Math.round((row.distance_meters ?? 0) * 100) / 100,
      }));
    });
  }

  async findVehiclesByGeofence(
    auth: AuthContext,
    geofenceId: string,
  ): Promise<GeofenceSpatialVehiclesView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const geofence = await tx.geofence.findFirst({
        where: { id: geofenceId, organizationId: auth.organizationId },
        select: { id: true, name: true },
      });
      if (!geofence) {
        throw new NotFoundException('Geofence not found.');
      }

      const evaluations = await tx.$queryRaw<Array<{ vehicle_id: string; is_inside: boolean }>>`
        SELECT
          vl."vehicle_id",
          CASE
            WHEN g."shape_type" = 'CIRCLE' AND g."center_geom" IS NOT NULL AND g."radius_meters" IS NOT NULL THEN
              public.ST_DWithin(vl."geom"::public.geography, g."center_geom"::public.geography, g."radius_meters")
            WHEN g."boundary_geom" IS NOT NULL THEN
              public.ST_Covers(g."boundary_geom", vl."geom")
            ELSE FALSE
          END AS is_inside
        FROM "public"."vehicle_locations" vl
        INNER JOIN "public"."geofences" g ON g."id" = ${geofenceId}::uuid
        INNER JOIN "public"."vehicles" v ON v."id" = vl."vehicle_id"
        WHERE vl."organization_id" = ${auth.organizationId}::uuid
          AND g."organization_id" = ${auth.organizationId}::uuid
          AND v."archived_at" IS NULL
          AND v."status" <> 'ARCHIVED'
          AND vl."geom" IS NOT NULL
      `;

      const insideVehicleIds: string[] = [];
      const outsideVehicleIds: string[] = [];
      for (const row of evaluations) {
        if (row.is_inside) {
          insideVehicleIds.push(row.vehicle_id);
        } else {
          outsideVehicleIds.push(row.vehicle_id);
        }
      }

      return {
        geofenceId: geofence.id,
        geofenceName: geofence.name,
        insideVehicleIds,
        outsideVehicleIds,
      };
    });
  }

  async getVehiclePlayback(
    auth: AuthContext,
    vehicleId: string,
    query: VehiclePlaybackQueryDto,
  ): Promise<VehicleRoutePlaybackResponse> {
    const safeLimit = Math.min(Math.max(query.limit ?? 300, 1), 1000);
    const fromDate = query.from ? new Date(query.from) : undefined;
    const toDate = query.to ? new Date(query.to) : undefined;
    const cursorDate = query.cursorRecordedAt ? new Date(query.cursorRecordedAt) : undefined;

    if (fromDate && Number.isNaN(fromDate.getTime())) {
      throw new BadRequestException('Invalid "from" ISO timestamp.');
    }
    if (toDate && Number.isNaN(toDate.getTime())) {
      throw new BadRequestException('Invalid "to" ISO timestamp.');
    }
    if (cursorDate && Number.isNaN(cursorDate.getTime())) {
      throw new BadRequestException('Invalid "cursorRecordedAt" ISO timestamp.');
    }
    if (fromDate && toDate && fromDate > toDate) {
      throw new BadRequestException('"from" timestamp must not exceed "to" timestamp.');
    }

    const effectiveLowerBound =
      cursorDate && (!fromDate || cursorDate > fromDate)
        ? { gt: cursorDate }
        : fromDate
          ? { gte: fromDate }
          : undefined;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: {
          id: vehicleId,
          organizationId: auth.organizationId,
          status: { not: VehicleStatus.ARCHIVED },
        },
        select: { id: true },
      });
      if (!vehicle) {
        throw new NotFoundException('Vehicle not found.');
      }

      const rows = await tx.telemetryEvent.findMany({
        where: {
          organizationId: auth.organizationId,
          vehicleId,
          ...(effectiveLowerBound || toDate
            ? {
                recordedAt: {
                  ...(effectiveLowerBound ?? {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        include: { device: { select: { deviceIdentifier: true } } },
        orderBy: { recordedAt: 'asc' },
        take: safeLimit + 1,
      });

      const hasMore = rows.length > safeLimit;
      const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
      const nextCursor = hasMore ? pageRows[pageRows.length - 1]!.recordedAt.toISOString() : null;

      let distanceMeters = 0;
      if (pageRows.length >= 2) {
        const lowerTs = pageRows[0]!.recordedAt;
        const upperTs = pageRows[pageRows.length - 1]!.recordedAt;
        const distResult = await tx.$queryRaw<Array<{ distance_meters: number | null }>>`
          SELECT
            COALESCE(
              public.ST_Length(
                public.ST_MakeLine(sub."geom" ORDER BY sub."recorded_at" ASC)::public.geography
              ),
              0
            ) AS distance_meters
          FROM (
            SELECT "geom", "recorded_at"
            FROM "public"."telemetry_events"
            WHERE "organization_id" = ${auth.organizationId}::uuid
              AND "vehicle_id" = ${vehicleId}::uuid
              AND "geom" IS NOT NULL
              AND "recorded_at" >= ${lowerTs}
              AND "recorded_at" <= ${upperTs}
            ORDER BY "recorded_at" ASC
            LIMIT ${safeLimit}
          ) sub
        `;
        distanceMeters = Math.round((distResult[0]?.distance_meters ?? 0) * 100) / 100;
      }

      const points: NormalizedTelemetry[] = pageRows.map((r) => ({
        vehicleId: r.vehicleId ?? vehicleId,
        deviceId: r.deviceId,
        deviceIdentifier: r.device.deviceIdentifier,
        latitude: r.latitude,
        longitude: r.longitude,
        speedKmh: r.speedKmh,
        heading: r.heading,
        ignitionOn: r.ignitionOn,
        odometerKm: r.odometerKm,
        accuracyMeters: r.accuracyMeters,
        ...(r.fuelLevelPct !== null ? { fuelLevelPct: r.fuelLevelPct } : {}),
        ...(normalizeSensorsRecord(r.sensorsJson)
          ? { sensors: normalizeSensorsRecord(r.sensorsJson) }
          : {}),
        ...(r.ingestProtocol ? { ingestProtocol: r.ingestProtocol as IngestProtocol } : {}),
        recordedAt: r.recordedAt.toISOString(),
        receivedAt: r.receivedAt.toISOString(),
        dataSource: r.dataSource as unknown as TelemetryDataSource,
        isSimulated: r.isSimulated,
        connectionStatus: r.connectionStatus as unknown as DeviceConnectionStatus,
      }));

      const maxSpeedKmh = points.reduce((max, p) => (p.speedKmh > max ? p.speedKmh : max), 0);

      return {
        vehicleId,
        points,
        nextCursor,
        summary: {
          pointCount: points.length,
          distanceMeters,
          startedAt: points.length > 0 ? points[0]!.recordedAt : null,
          endedAt: points.length > 0 ? points[points.length - 1]!.recordedAt : null,
          maxSpeedKmh,
          containsSimulated: points.some((p) => p.isSimulated),
        },
      };
    });
  }

  private mapLocationRow(row: RawSpatialLocationRow, now: Date): LiveVehicleTrackingView {
    const connectionStatus = computeDeviceConnectionStatus(row.recorded_at, now);
    const configuredDeviceCount = Number(row.configured_device_count ?? 1);
    const hasConfiguredGps = configuredDeviceCount > 0;
    const locationClassification = classifyLocationStatus(row.recorded_at, hasConfiguredGps, now);
    const dataSource = row.data_source as TelemetryDataSource;
    return {
      vehicleId: row.vehicle_id,
      registrationNumber: row.registration_number,
      vehicleName: row.vehicle_name,
      vehicleType: row.vehicle_type,
      assignedDriverName: row.assigned_driver_name ?? null,
      activeTrip: row.active_trip_json ?? null,
      lastUpdatedAt: row.recorded_at.toISOString(),
      connectionStatus,
      locationClassification,
      hasConfiguredGps,
      configuredDeviceCount,
      dataOrigin: (row.data_origin as DataOrigin | undefined) ?? DataOrigin.PRODUCTION,
      isSimulated: row.is_simulated,
      dataSource,
      telemetry: {
        vehicleId: row.vehicle_id,
        deviceId: row.device_id,
        deviceIdentifier: row.device_identifier,
        latitude: row.latitude,
        longitude: row.longitude,
        speedKmh: row.speed_kmh,
        heading: row.heading,
        ignitionOn: row.ignition_on,
        odometerKm: row.odometer_km,
        accuracyMeters: row.accuracy_meters,
        ...(row.fuel_level_pct !== null ? { fuelLevelPct: row.fuel_level_pct } : {}),
        ...(normalizeSensorsRecord(row.sensors_json)
          ? { sensors: normalizeSensorsRecord(row.sensors_json) }
          : {}),
        ...(row.ingest_protocol ? { ingestProtocol: row.ingest_protocol as IngestProtocol } : {}),
        recordedAt: row.recorded_at.toISOString(),
        dataSource,
        isSimulated: row.is_simulated,
        connectionStatus,
      },
    };
  }
}
