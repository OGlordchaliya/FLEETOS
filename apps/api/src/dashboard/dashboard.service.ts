import { Injectable } from '@nestjs/common';
import {
  AlertPriority,
  AlertStatus,
  DataOrigin as PrismaDataOrigin,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  Prisma,
  TripStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  classifyLocationStatus,
  CompletenessStatus,
  DashboardSummaryView,
  DeviceConnectionStatus,
  evaluateDriverCompleteness,
  evaluateGpsDeviceCompleteness,
  evaluateTripCompleteness,
  evaluateVehicleCompleteness,
  LocationClassification,
} from '@fleetos/shared-types';
import { resolveVehicleLatestTimestamp } from '../gps/gps-selection.helper';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface SqlVehicleAggRow {
  total: number;
  active: number;
  inactive: number;
  moving: number;
  stopped: number;
  maintenance: number;
  without_driver: number;
  without_gps: number;
  stale_gps: number;
  last_known_vehicles: number;
  offline_gps: number;
  unavailable_location: number;
  unconfigured_vehicles: number;
  vehicles_without_location: number;
  production_vehicles: number;
  demonstration_vehicles: number;
  complete_count: number;
  partial_count: number;
  incomplete_count: number;
  pending_verification_count: number;
  regulatory_alerts_count: number;
}

interface SqlDriverAggRow {
  total: number;
  available: number;
  assigned: number;
  unassigned: number;
  incomplete_profiles: number;
  production_drivers: number;
  demonstration_drivers: number;
  complete_count: number;
  partial_count: number;
  incomplete_count: number;
  regulatory_alerts_count: number;
}

interface SqlTripAggRow {
  planned: number;
  assigned: number;
  unassigned: number;
  in_progress: number;
  delayed: number;
  completed: number;
  cancelled: number;
  production_trips: number;
  demonstration_trips: number;
  complete_count: number;
  partial_count: number;
  incomplete_count: number;
}

interface SqlGpsAggRow {
  connected_devices: number;
  stale_telemetry: number;
  disconnected_devices: number;
  unassigned_devices: number;
  production_devices: number;
  demonstration_devices: number;
  complete_count: number;
  partial_count: number;
  incomplete_count: number;
  pending_verification_count: number;
}

interface SqlDomainStatsRow {
  prod_fuel_count: number;
  demo_fuel_count: number;
  prod_maint_count: number;
  demo_maint_count: number;
  prod_alerts_count: number;
  demo_alerts_count: number;
  demo_routes_count: number;
  sim_telemetry_count: number;
  prod_alerts_open: number;
  prod_alerts_critical: number;
  demo_alerts_open: number;
  demo_alerts_critical: number;
  prod_fuel_liters_30d: number;
  prod_fuel_cost_30d: number;
  prod_fuel_estimated_30d: number;
  demo_fuel_liters_30d: number;
  demo_fuel_cost_30d: number;
  demo_fuel_estimated_30d: number;
  prod_maint_cost_30d: number;
  demo_maint_cost_30d: number;
  prod_upcoming_schedules: number;
  demo_upcoming_schedules: number;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(auth: AuthContext): Promise<DashboardSummaryView> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400 * 1000);
    const now = new Date();
    const upcomingDeadline = new Date(now.getTime() + 14 * 86400 * 1000);

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (typeof tx.$queryRaw === 'function' && UUID_REGEX.test(auth.organizationId)) {
        return this.computeSummaryViaDatabaseAggregations(
          tx,
          auth.organizationId,
          now,
          thirtyDaysAgo,
          upcomingDeadline,
        );
      }

      return this.computeSummaryViaPrismaModels(
        tx,
        auth.organizationId,
        now,
        thirtyDaysAgo,
        upcomingDeadline,
      );
    });
  }

  private async computeSummaryViaDatabaseAggregations(
    tx: Prisma.TransactionClient,
    organizationId: string,
    now: Date,
    thirtyDaysAgo: Date,
    upcomingDeadline: Date,
  ): Promise<DashboardSummaryView> {
    const liveCutoff = new Date(now.getTime() - 5 * 60 * 1000);
    const staleCutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const lastKnownCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [vehRows, drvRows, tripRows, gpsRows, domainRows] = await Promise.all([
      tx.$queryRaw<SqlVehicleAggRow[]>`
        WITH veh_base AS (
          SELECT
            v."status"::text AS status,
            v."data_origin"::text AS data_origin,
            EXISTS (
              SELECT 1 FROM "public"."vehicle_assignments" va
              WHERE va."vehicle_id" = v."id" AND va."is_active" = TRUE
            ) AS has_driver,
            COALESCE(dev_agg."dev_count", 0)::int AS dev_count,
            CASE
              WHEN vl."recorded_at" IS NULL THEN dev_agg."max_dev_ts"
              WHEN dev_agg."max_dev_ts" IS NULL THEN vl."recorded_at"
              WHEN dev_agg."max_dev_ts" > vl."recorded_at" THEN dev_agg."max_dev_ts"
              ELSE vl."recorded_at"
            END AS latest_ts,
            (
              v."manufacturer" IS NULL OR v."model" IS NULL OR v."year" IS NULL
              OR v."vehicle_type" IS NULL OR v."vehicle_type" = 'UNSPECIFIED'
            ) AS missing_specs,
            (
              (v."insurance_expiry" IS NOT NULL AND v."insurance_expiry" < ${now})
              OR (v."registration_expiry" IS NOT NULL AND v."registration_expiry" < ${now})
              OR (v."fitness_expiry" IS NOT NULL AND v."fitness_expiry" < ${now})
              OR (v."permit_expiry" IS NOT NULL AND v."permit_expiry" < ${now})
              OR (v."pollution_expiry" IS NOT NULL AND v."pollution_expiry" < ${now})
            ) AS has_reg_risk
          FROM "public"."vehicles" v
          LEFT JOIN "public"."vehicle_locations" vl ON vl."vehicle_id" = v."id"
          LEFT JOIN LATERAL (
            SELECT
              COUNT(*)::int AS dev_count,
              MAX(gd."last_telemetry_at") AS max_dev_ts
            FROM "public"."gps_devices" gd
            WHERE gd."organization_id" = ${organizationId}::uuid
              AND gd."vehicle_id" = v."id"
          ) dev_agg ON TRUE
          WHERE v."organization_id" = ${organizationId}::uuid
            AND v."status" <> 'ARCHIVED'
        ),
        veh_eval AS (
          SELECT
            *,
            (latest_ts IS NOT NULL) AS has_telemetry,
            (
              (CASE WHEN NOT has_driver THEN 1 ELSE 0 END)
              + (CASE WHEN dev_count = 0 THEN 1 ELSE 0 END)
            ) AS op_warn_count,
            (
              (CASE WHEN NOT has_driver THEN 1 ELSE 0 END)
              + (CASE WHEN dev_count = 0 OR latest_ts IS NULL THEN 1 ELSE 0 END)
              + (CASE WHEN missing_specs THEN 1 ELSE 0 END)
              + (CASE WHEN has_reg_risk THEN 1 ELSE 0 END)
            ) AS issue_count
          FROM veh_base
        )
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
          COUNT(*) FILTER (WHERE status = 'INACTIVE')::int AS inactive,
          COUNT(*) FILTER (WHERE status = 'MOVING')::int AS moving,
          COUNT(*) FILTER (WHERE status = 'STOPPED')::int AS stopped,
          COUNT(*) FILTER (WHERE status = 'MAINTENANCE')::int AS maintenance,
          COUNT(*) FILTER (WHERE NOT has_driver)::int AS without_driver,
          COUNT(*) FILTER (WHERE dev_count = 0)::int AS without_gps,
          COUNT(*) FILTER (WHERE dev_count > 0 AND latest_ts IS NOT NULL AND latest_ts < ${liveCutoff} AND latest_ts >= ${staleCutoff})::int AS stale_gps,
          COUNT(*) FILTER (WHERE dev_count > 0 AND latest_ts IS NOT NULL AND latest_ts < ${staleCutoff} AND latest_ts >= ${lastKnownCutoff})::int AS last_known_vehicles,
          COUNT(*) FILTER (WHERE dev_count > 0 AND latest_ts IS NOT NULL AND latest_ts < ${staleCutoff})::int AS offline_gps,
          COUNT(*) FILTER (WHERE dev_count > 0 AND latest_ts IS NULL)::int AS unavailable_location,
          COUNT(*) FILTER (WHERE dev_count = 0 AND latest_ts IS NULL)::int AS unconfigured_vehicles,
          COUNT(*) FILTER (WHERE latest_ts IS NULL)::int AS vehicles_without_location,
          COUNT(*) FILTER (WHERE data_origin <> 'DEMONSTRATION')::int AS production_vehicles,
          COUNT(*) FILTER (WHERE data_origin = 'DEMONSTRATION')::int AS demonstration_vehicles,
          COUNT(*) FILTER (WHERE issue_count = 0)::int AS complete_count,
          COUNT(*) FILTER (WHERE dev_count > 0 AND NOT has_telemetry AND issue_count = 1 AND op_warn_count = 0 AND NOT has_reg_risk)::int AS pending_verification_count,
          COUNT(*) FILTER (WHERE has_reg_risk OR (op_warn_count > 0 AND issue_count >= 2))::int AS incomplete_count,
          COUNT(*) FILTER (WHERE issue_count > 0 AND NOT (dev_count > 0 AND NOT has_telemetry AND issue_count = 1 AND op_warn_count = 0 AND NOT has_reg_risk) AND NOT (has_reg_risk OR (op_warn_count > 0 AND issue_count >= 2)))::int AS partial_count,
          COUNT(*) FILTER (WHERE has_reg_risk)::int AS regulatory_alerts_count
        FROM veh_eval
      `,
      tx.$queryRaw<SqlDriverAggRow[]>`
        WITH drv_base AS (
          SELECT
            d."availability_status" AS availability_status,
            d."data_origin"::text AS data_origin,
            EXISTS (
              SELECT 1 FROM "public"."vehicle_assignments" va
              WHERE va."driver_id" = d."id" AND va."is_active" = TRUE
            ) AS has_vehicle,
            (d."licence_number" IS NULL OR BTRIM(d."licence_number") = '') AS missing_licence,
            (d."licence_expiry" IS NOT NULL AND d."licence_expiry" < ${now}) AS expired_licence,
            (d."licence_expiry" IS NULL OR d."licence_expiry" < ${now}) AS issue_expiry,
            (d."phone" IS NULL OR BTRIM(d."phone") = '') AS missing_phone
          FROM "public"."drivers" d
          WHERE d."organization_id" = ${organizationId}::uuid
            AND d."archived_at" IS NULL
        ),
        drv_eval AS (
          SELECT
            *,
            (missing_licence OR expired_licence) AS has_reg_risk,
            (NOT has_vehicle) AS has_op_warn,
            (
              (CASE WHEN missing_licence THEN 1 ELSE 0 END)
              + (CASE WHEN issue_expiry THEN 1 ELSE 0 END)
              + (CASE WHEN NOT has_vehicle THEN 1 ELSE 0 END)
              + (CASE WHEN missing_phone THEN 1 ELSE 0 END)
            ) AS issue_count
          FROM drv_base
        )
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE availability_status = 'AVAILABLE')::int AS available,
          COUNT(*) FILTER (WHERE has_vehicle)::int AS assigned,
          COUNT(*) FILTER (WHERE NOT has_vehicle)::int AS unassigned,
          COUNT(*) FILTER (WHERE issue_count > 0)::int AS incomplete_profiles,
          COUNT(*) FILTER (WHERE data_origin <> 'DEMONSTRATION')::int AS production_drivers,
          COUNT(*) FILTER (WHERE data_origin = 'DEMONSTRATION')::int AS demonstration_drivers,
          COUNT(*) FILTER (WHERE issue_count = 0)::int AS complete_count,
          COUNT(*) FILTER (WHERE has_reg_risk OR (has_op_warn AND issue_count >= 2))::int AS incomplete_count,
          COUNT(*) FILTER (WHERE issue_count > 0 AND NOT (has_reg_risk OR (has_op_warn AND issue_count >= 2)))::int AS partial_count,
          COUNT(*) FILTER (WHERE has_reg_risk)::int AS regulatory_alerts_count
        FROM drv_eval
      `,
      tx.$queryRaw<SqlTripAggRow[]>`
        SELECT
          COUNT(*) FILTER (WHERE "status" = 'PLANNED')::int AS planned,
          COUNT(*) FILTER (WHERE "status" = 'ASSIGNED')::int AS assigned,
          COUNT(*) FILTER (WHERE "status" IN ('PLANNED', 'ASSIGNED') AND ("vehicle_id" IS NULL OR "driver_id" IS NULL))::int AS unassigned,
          COUNT(*) FILTER (WHERE "status" = 'IN_PROGRESS')::int AS in_progress,
          COUNT(*) FILTER (WHERE "status" = 'DELAYED')::int AS delayed,
          COUNT(*) FILTER (WHERE "status" = 'COMPLETED')::int AS completed,
          COUNT(*) FILTER (WHERE "status" = 'CANCELLED')::int AS cancelled,
          COUNT(*) FILTER (WHERE "data_origin" <> 'DEMONSTRATION')::int AS production_trips,
          COUNT(*) FILTER (WHERE "data_origin" = 'DEMONSTRATION')::int AS demonstration_trips,
          COUNT(*) FILTER (WHERE "status" IN ('PLANNED', 'ASSIGNED') AND "vehicle_id" IS NOT NULL AND "driver_id" IS NOT NULL)::int AS complete_count,
          COUNT(*) FILTER (WHERE "status" IN ('PLANNED', 'ASSIGNED') AND ("vehicle_id" IS NULL) <> ("driver_id" IS NULL))::int AS partial_count,
          COUNT(*) FILTER (WHERE "status" IN ('PLANNED', 'ASSIGNED') AND "vehicle_id" IS NULL AND "driver_id" IS NULL)::int AS incomplete_count
        FROM "public"."trips"
        WHERE "organization_id" = ${organizationId}::uuid
      `,
      tx.$queryRaw<SqlGpsAggRow[]>`
        WITH gps_base AS (
          SELECT
            gd."vehicle_id" IS NOT NULL AS has_vehicle,
            gd."last_telemetry_at",
            gd."data_origin"::text AS data_origin,
            (gd."last_telemetry_at" IS NOT NULL AND gd."last_telemetry_at" >= ${liveCutoff}) AS is_online,
            (gd."last_telemetry_at" IS NOT NULL AND gd."last_telemetry_at" < ${liveCutoff} AND gd."last_telemetry_at" >= ${staleCutoff}) AS is_stale,
            (gd."last_telemetry_at" IS NOT NULL AND gd."last_telemetry_at" < ${staleCutoff}) AS is_offline
          FROM "public"."gps_devices" gd
          WHERE gd."organization_id" = ${organizationId}::uuid
        )
        SELECT
          COUNT(*) FILTER (WHERE is_online)::int AS connected_devices,
          COUNT(*) FILTER (WHERE is_stale)::int AS stale_telemetry,
          COUNT(*) FILTER (WHERE is_offline)::int AS disconnected_devices,
          COUNT(*) FILTER (WHERE NOT has_vehicle)::int AS unassigned_devices,
          COUNT(*) FILTER (WHERE data_origin <> 'DEMONSTRATION')::int AS production_devices,
          COUNT(*) FILTER (WHERE data_origin = 'DEMONSTRATION')::int AS demonstration_devices,
          COUNT(*) FILTER (WHERE has_vehicle AND is_online)::int AS complete_count,
          COUNT(*) FILTER (WHERE has_vehicle AND "last_telemetry_at" IS NULL)::int AS pending_verification_count,
          COUNT(*) FILTER (WHERE NOT has_vehicle AND "last_telemetry_at" IS NULL)::int AS incomplete_count,
          COUNT(*) FILTER (WHERE (NOT has_vehicle AND "last_telemetry_at" IS NOT NULL) OR (has_vehicle AND (is_stale OR is_offline)))::int AS partial_count
        FROM gps_base
      `,
      tx.$queryRaw<SqlDomainStatsRow[]>`
        SELECT
          (SELECT COUNT(*)::int FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION') AS prod_fuel_count,
          (SELECT COUNT(*)::int FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION') AS demo_fuel_count,
          (SELECT COUNT(*)::int FROM "public"."maintenance_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION') AS prod_maint_count,
          (SELECT COUNT(*)::int FROM "public"."maintenance_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION') AS demo_maint_count,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION') AS prod_alerts_count,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION') AS demo_alerts_count,
          (SELECT COUNT(*)::int FROM "public"."routes" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION') AS demo_routes_count,
          (SELECT COUNT(*)::int FROM "public"."telemetry_events" WHERE "organization_id" = ${organizationId}::uuid AND "is_simulated" = TRUE) AS sim_telemetry_count,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "status" IN ('OPEN', 'ACKNOWLEDGED')) AS prod_alerts_open,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "status" IN ('OPEN', 'ACKNOWLEDGED') AND "priority" = 'CRITICAL') AS prod_alerts_critical,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "status" IN ('OPEN', 'ACKNOWLEDGED')) AS demo_alerts_open,
          (SELECT COUNT(*)::int FROM "public"."alerts" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "status" IN ('OPEN', 'ACKNOWLEDGED') AND "priority" = 'CRITICAL') AS demo_alerts_critical,
          (SELECT COALESCE(SUM("liters"), 0)::double precision FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo}) AS prod_fuel_liters_30d,
          (SELECT COALESCE(SUM("cost_amount"), 0)::double precision FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo}) AS prod_fuel_cost_30d,
          (SELECT COUNT(*)::int FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo} AND "is_estimated" = TRUE) AS prod_fuel_estimated_30d,
          (SELECT COALESCE(SUM("liters"), 0)::double precision FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo}) AS demo_fuel_liters_30d,
          (SELECT COALESCE(SUM("cost_amount"), 0)::double precision FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo}) AS demo_fuel_cost_30d,
          (SELECT COUNT(*)::int FROM "public"."fuel_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "recorded_at" >= ${thirtyDaysAgo} AND "is_estimated" = TRUE) AS demo_fuel_estimated_30d,
          (SELECT COALESCE(SUM("total_cost"), 0)::double precision FROM "public"."maintenance_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "serviced_at" >= ${thirtyDaysAgo}) AS prod_maint_cost_30d,
          (SELECT COALESCE(SUM("total_cost"), 0)::double precision FROM "public"."maintenance_records" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "serviced_at" >= ${thirtyDaysAgo}) AS demo_maint_cost_30d,
          (SELECT COUNT(*)::int FROM "public"."maintenance_schedules" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" <> 'DEMONSTRATION' AND "is_active" = TRUE AND "next_due_date" <= ${upcomingDeadline}) AS prod_upcoming_schedules,
          (SELECT COUNT(*)::int FROM "public"."maintenance_schedules" WHERE "organization_id" = ${organizationId}::uuid AND "data_origin" = 'DEMONSTRATION' AND "is_active" = TRUE AND "next_due_date" <= ${upcomingDeadline}) AS demo_upcoming_schedules
      `,
    ]);

    const v = vehRows[0]!;
    const d = drvRows[0]!;
    const t = tripRows[0]!;
    const g = gpsRows[0]!;
    const dm = domainRows[0]!;

    const prodByCat = {
      vehicles: v.production_vehicles,
      drivers: d.production_drivers,
      trips: t.production_trips,
      gpsDevices: g.production_devices,
      fuelRecords: dm.prod_fuel_count,
      maintenanceRecords: dm.prod_maint_count,
      alerts: dm.prod_alerts_count,
    };
    const productionRecordsTotal =
      prodByCat.vehicles +
      prodByCat.drivers +
      prodByCat.trips +
      prodByCat.gpsDevices +
      prodByCat.fuelRecords +
      prodByCat.maintenanceRecords +
      prodByCat.alerts;

    const demonstrationRecordsTotal =
      v.demonstration_vehicles +
      d.demonstration_drivers +
      t.demonstration_trips +
      g.demonstration_devices +
      dm.demo_routes_count +
      dm.demo_fuel_count +
      dm.demo_maint_count +
      dm.demo_alerts_count;

    const { dataMode, activeDataMode } = resolveDataModeClassification(
      productionRecordsTotal,
      demonstrationRecordsTotal,
    );

    const isDemoOnly = dataMode === 'DEMO';

    return {
      vehicles: {
        total: v.total,
        active: v.active,
        inactive: v.inactive,
        moving: v.moving,
        stopped: v.stopped,
        maintenance: v.maintenance,
        withoutDriver: v.without_driver,
        withoutGps: v.without_gps,
        staleGps: v.stale_gps,
        offlineGps: v.offline_gps,
        unavailableLocation: v.unavailable_location,
      },
      drivers: {
        total: d.total,
        available: d.available,
        assigned: d.assigned,
        unassigned: d.unassigned,
        incompleteProfiles: d.incomplete_profiles,
      },
      trips: {
        plannedOrAssigned: t.planned + t.assigned,
        planned: t.planned,
        assigned: t.assigned,
        unassigned: t.unassigned,
        inProgress: t.in_progress,
        delayed: t.delayed,
        completed: t.completed,
        cancelled: t.cancelled,
      },
      gps: {
        connectedDevices: g.connected_devices,
        disconnectedDevices: g.disconnected_devices,
        unassignedDevices: g.unassigned_devices,
        lastKnownVehicles: v.last_known_vehicles,
        staleTelemetry: g.stale_telemetry,
        vehiclesWithoutLocation: v.vehicles_without_location,
        unconfiguredVehicles: v.unconfigured_vehicles,
      },
      completeness: {
        completeCount: v.complete_count + d.complete_count + t.complete_count + g.complete_count,
        partialCount: v.partial_count + d.partial_count + t.partial_count + g.partial_count,
        incompleteCount:
          v.incomplete_count + d.incomplete_count + t.incomplete_count + g.incomplete_count,
        pendingVerificationCount: v.pending_verification_count + g.pending_verification_count,
        regulatoryAlertsCount: v.regulatory_alerts_count + d.regulatory_alerts_count,
      },
      dataClassification: {
        activeDataMode,
        dataMode,
        productionVehicles: v.production_vehicles,
        productionRecordsTotal,
        productionRecordsByCategory: prodByCat,
        demonstrationVehicles: v.demonstration_vehicles,
        demonstrationRecordsTotal,
        simulatedTelemetryEventsCount: dm.sim_telemetry_count,
        demonstrationAnalytics: {
          alertsOpen: dm.demo_alerts_open,
          alertsCritical: dm.demo_alerts_critical,
          fuelCostLast30Days: Number(dm.demo_fuel_cost_30d.toFixed(2)),
          maintenanceCostLast30Days: Number(dm.demo_maint_cost_30d.toFixed(2)),
        },
      },
      alerts: {
        open: isDemoOnly ? dm.demo_alerts_open : dm.prod_alerts_open,
        critical: isDemoOnly ? dm.demo_alerts_critical : dm.prod_alerts_critical,
      },
      fuelLast30Days: {
        totalLiters: Number(
          (isDemoOnly ? dm.demo_fuel_liters_30d : dm.prod_fuel_liters_30d).toFixed(2),
        ),
        totalCost: Number(
          (isDemoOnly ? dm.demo_fuel_cost_30d : dm.prod_fuel_cost_30d).toFixed(2),
        ),
        containsEstimatedData:
          (isDemoOnly ? dm.demo_fuel_estimated_30d : dm.prod_fuel_estimated_30d) > 0,
      },
      maintenanceLast30Days: {
        totalCost: Number((isDemoOnly ? dm.demo_maint_cost_30d : dm.prod_maint_cost_30d).toFixed(2)),
        upcomingSchedulesCount: isDemoOnly
          ? dm.demo_upcoming_schedules
          : dm.prod_upcoming_schedules,
      },
    };
  }

  private async computeSummaryViaPrismaModels(
    tx: Prisma.TransactionClient,
    organizationId: string,
    now: Date,
    thirtyDaysAgo: Date,
    upcomingDeadline: Date,
  ): Promise<DashboardSummaryView> {
    const [
      vehicleRows,
      driverRows,
      tripRows,
      gpsDeviceRows,
      openProdAlerts,
      criticalProdAlerts,
      openDemoAlerts,
      criticalDemoAlerts,
      fuelProdAgg,
      fuelDemoAgg,
      estimatedProdFuelCount,
      maintProdAgg,
      maintDemoAgg,
      upcomingProdSchedules,
      upcomingDemoSchedules,
      demoTelemetryCount,
      prodFuelCount,
      demoFuelCount,
      prodMaintCount,
      demoMaintCount,
      prodAlertCount,
      demoAlertCount,
      demoRouteCount,
    ] = await Promise.all([
      tx.vehicle.findMany({
        where: { organizationId, status: { not: VehicleStatus.ARCHIVED } },
        select: {
          id: true,
          status: true,
          vehicleType: true,
          manufacturer: true,
          model: true,
          year: true,
          dataOrigin: true,
          insuranceExpiry: true,
          registrationExpiry: true,
          fitnessExpiry: true,
          permitExpiry: true,
          pollutionExpiry: true,
          assignments: {
            where: { isActive: true },
            select: { id: true },
            take: 1,
          },
          gpsDevices: {
            select: { id: true, lastTelemetryAt: true, updatedAt: true },
          },
          location: {
            select: { recordedAt: true },
          },
        },
      }),
      tx.driver.findMany({
        where: { organizationId, archivedAt: null },
        select: {
          id: true,
          userId: true,
          phone: true,
          licenceNumber: true,
          licenceExpiry: true,
          availabilityStatus: true,
          dataOrigin: true,
          assignments: {
            where: { isActive: true },
            select: { id: true },
            take: 1,
          },
        },
      }),
      tx.trip.findMany({
        where: { organizationId },
        select: {
          id: true,
          routeId: true,
          vehicleId: true,
          driverId: true,
          status: true,
          dataOrigin: true,
        },
      }),
      tx.gpsDevice.findMany({
        where: { organizationId },
        select: {
          id: true,
          vehicleId: true,
          lastTelemetryAt: true,
          dataOrigin: true,
        },
      }),
      tx.alert.count({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
        },
      }),
      tx.alert.count({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
          priority: AlertPriority.CRITICAL,
        },
      }),
      tx.alert.count({
        where: {
          organizationId,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
        },
      }),
      tx.alert.count({
        where: {
          organizationId,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
          priority: AlertPriority.CRITICAL,
        },
      }),
      tx.fuelRecord.aggregate({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          recordedAt: { gte: thirtyDaysAgo },
        },
        _sum: { liters: true, costAmount: true },
      }),
      tx.fuelRecord.aggregate({
        where: {
          organizationId,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          recordedAt: { gte: thirtyDaysAgo },
        },
        _sum: { liters: true, costAmount: true },
      }),
      tx.fuelRecord.count({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          recordedAt: { gte: thirtyDaysAgo },
          isEstimated: true,
        },
      }),
      tx.maintenanceRecord.aggregate({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          servicedAt: { gte: thirtyDaysAgo },
        },
        _sum: { totalCost: true },
      }),
      tx.maintenanceRecord.aggregate({
        where: {
          organizationId,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          servicedAt: { gte: thirtyDaysAgo },
        },
        _sum: { totalCost: true },
      }),
      tx.maintenanceSchedule.count({
        where: {
          organizationId,
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          isActive: true,
          nextDueDate: { lte: upcomingDeadline },
        },
      }),
      tx.maintenanceSchedule.count({
        where: {
          organizationId,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          isActive: true,
          nextDueDate: { lte: upcomingDeadline },
        },
      }),
      tx.telemetryEvent.count({
        where: { organizationId, isSimulated: true },
      }),
      tx.fuelRecord.count({
        where: { organizationId, dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION } },
      }),
      tx.fuelRecord.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.maintenanceRecord.count({
        where: { organizationId, dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION } },
      }),
      tx.maintenanceRecord.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.alert.count({
        where: { organizationId, dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION } },
      }),
      tx.alert.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.route.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
    ]);

    let active = 0;
    let inactive = 0;
    let moving = 0;
    let stopped = 0;
    let maintenance = 0;
    let withoutDriver = 0;
    let withoutGps = 0;
    let staleGps = 0;
    let offlineGps = 0;
    let unavailableLocation = 0;
    let lastKnownVehicles = 0;
    let unconfiguredVehicles = 0;
    let vehiclesWithoutLocation = 0;
    let productionVehicles = 0;
    let demonstrationVehicles = 0;

    let completeCount = 0;
    let partialCount = 0;
    let incompleteCount = 0;
    let pendingVerificationCount = 0;
    let regulatoryAlertsCount = 0;

    const countCompleteness = (summary: {
      status: CompletenessStatus;
      hasRegulatoryRisk: boolean;
    }) => {
      if (summary.status === CompletenessStatus.COMPLETE) completeCount += 1;
      else if (summary.status === CompletenessStatus.PARTIAL) partialCount += 1;
      else if (summary.status === CompletenessStatus.INCOMPLETE) incompleteCount += 1;
      else pendingVerificationCount += 1;

      if (summary.hasRegulatoryRisk) regulatoryAlertsCount += 1;
    };

    for (const v of vehicleRows) {
      if (v.status === VehicleStatus.ACTIVE) active += 1;
      else if (v.status === VehicleStatus.INACTIVE) inactive += 1;
      else if (v.status === VehicleStatus.MOVING) moving += 1;
      else if (v.status === VehicleStatus.STOPPED) stopped += 1;
      else if (v.status === VehicleStatus.MAINTENANCE) maintenance += 1;

      if (v.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demonstrationVehicles += 1;
      else productionVehicles += 1;

      const hasDriver = v.assignments.length > 0;
      const deviceCount = v.gpsDevices.length;
      if (!hasDriver) withoutDriver += 1;
      if (deviceCount === 0) withoutGps += 1;

      const latestGpsAt = resolveVehicleLatestTimestamp(v.location?.recordedAt, v.gpsDevices);

      const locClass = classifyLocationStatus(latestGpsAt, deviceCount > 0, now);
      if (locClass === LocationClassification.STALE) staleGps += 1;
      else if (locClass === LocationClassification.LAST_KNOWN) {
        lastKnownVehicles += 1;
        offlineGps += 1;
      } else if (locClass === LocationClassification.OFFLINE) {
        offlineGps += 1;
      } else if (locClass === LocationClassification.UNAVAILABLE) {
        unavailableLocation += 1;
        vehiclesWithoutLocation += 1;
      } else if (locClass === LocationClassification.NOT_CONFIGURED) {
        unconfiguredVehicles += 1;
        vehiclesWithoutLocation += 1;
      }

      countCompleteness(
        evaluateVehicleCompleteness(
          {
            vehicleType: v.vehicleType,
            manufacturer: v.manufacturer,
            model: v.model,
            year: v.year,
            assignedDriverId: v.assignments[0]?.id ?? null,
            gpsDeviceCount: deviceCount,
            hasTelemetry: Boolean(latestGpsAt),
            insuranceExpiry: v.insuranceExpiry,
            registrationExpiry: v.registrationExpiry,
            fitnessExpiry: v.fitnessExpiry,
            permitExpiry: v.permitExpiry,
            pollutionExpiry: v.pollutionExpiry,
          },
          now,
        ),
      );
    }

    let availableDrivers = 0;
    let assignedDrivers = 0;
    let unassignedDrivers = 0;
    let incompleteDrivers = 0;
    let productionDrivers = 0;
    let demoDrivers = 0;

    for (const d of driverRows) {
      if (d.availabilityStatus === 'AVAILABLE') availableDrivers += 1;
      const isAssigned = d.assignments.length > 0;
      if (isAssigned) assignedDrivers += 1;
      else unassignedDrivers += 1;
      if (d.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoDrivers += 1;
      else productionDrivers += 1;

      const comp = evaluateDriverCompleteness(
        {
          licenceNumber: d.licenceNumber,
          licenceExpiry: d.licenceExpiry,
          phone: d.phone,
          userId: d.userId,
          assignedVehicleId: isAssigned ? d.assignments[0]!.id : null,
          piiRedacted: false,
        },
        now,
      );
      if (comp.status !== CompletenessStatus.COMPLETE) incompleteDrivers += 1;
      countCompleteness(comp);
    }

    let planned = 0;
    let assignedTrips = 0;
    let unassignedTrips = 0;
    let inProgressTrips = 0;
    let delayedTrips = 0;
    let completedTrips = 0;
    let cancelledTrips = 0;
    let productionTrips = 0;
    let demoTrips = 0;

    for (const t of tripRows) {
      if (t.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoTrips += 1;
      else productionTrips += 1;

      if (t.status === TripStatus.PLANNED) {
        planned += 1;
        if (!t.vehicleId || !t.driverId) unassignedTrips += 1;
      } else if (t.status === TripStatus.ASSIGNED) {
        assignedTrips += 1;
        if (!t.vehicleId || !t.driverId) unassignedTrips += 1;
      } else if (t.status === TripStatus.IN_PROGRESS) {
        inProgressTrips += 1;
      } else if (t.status === TripStatus.DELAYED) {
        delayedTrips += 1;
      } else if (t.status === TripStatus.COMPLETED) {
        completedTrips += 1;
      } else if (t.status === TripStatus.CANCELLED) {
        cancelledTrips += 1;
      }

      if (t.status === TripStatus.PLANNED || t.status === TripStatus.ASSIGNED) {
        countCompleteness(
          evaluateTripCompleteness({
            vehicleId: t.vehicleId,
            driverId: t.driverId,
            routeId: t.routeId,
          }),
        );
      }
    }

    let connectedDevices = 0;
    let disconnectedDevices = 0;
    let unassignedDevices = 0;
    let staleTelemetry = 0;
    let productionDevices = 0;
    let demoDevices = 0;

    for (const gd of gpsDeviceRows) {
      if (gd.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoDevices += 1;
      else productionDevices += 1;
      if (!gd.vehicleId) unassignedDevices += 1;

      const devStatus = computeDeviceConnectionStatus(gd.lastTelemetryAt, now);
      if (devStatus === DeviceConnectionStatus.ONLINE) connectedDevices += 1;
      else if (devStatus === DeviceConnectionStatus.STALE) staleTelemetry += 1;
      else if (
        devStatus === DeviceConnectionStatus.OFFLINE ||
        devStatus === (PrismaDeviceConnectionStatus.OFFLINE as unknown as DeviceConnectionStatus)
      ) {
        disconnectedDevices += 1;
      }

      countCompleteness(
        evaluateGpsDeviceCompleteness({
          vehicleId: gd.vehicleId,
          lastTelemetryAt: gd.lastTelemetryAt,
          connectionStatus: devStatus,
        }),
      );
    }

    const prodByCat = {
      vehicles: productionVehicles,
      drivers: productionDrivers,
      trips: productionTrips,
      gpsDevices: productionDevices,
      fuelRecords: prodFuelCount,
      maintenanceRecords: prodMaintCount,
      alerts: prodAlertCount,
    };
    const productionRecordsTotal =
      prodByCat.vehicles +
      prodByCat.drivers +
      prodByCat.trips +
      prodByCat.gpsDevices +
      prodByCat.fuelRecords +
      prodByCat.maintenanceRecords +
      prodByCat.alerts;

    const demonstrationRecordsTotal =
      demonstrationVehicles +
      demoDrivers +
      demoTrips +
      demoDevices +
      demoRouteCount +
      demoFuelCount +
      demoMaintCount +
      demoAlertCount;

    const { dataMode, activeDataMode } = resolveDataModeClassification(
      productionRecordsTotal,
      demonstrationRecordsTotal,
    );

    const isDemoOnly = dataMode === 'DEMO';

    return {
      vehicles: {
        total: active + inactive + moving + stopped + maintenance,
        active,
        inactive,
        moving,
        stopped,
        maintenance,
        withoutDriver,
        withoutGps,
        staleGps,
        offlineGps,
        unavailableLocation,
      },
      drivers: {
        total: driverRows.length,
        available: availableDrivers,
        assigned: assignedDrivers,
        unassigned: unassignedDrivers,
        incompleteProfiles: incompleteDrivers,
      },
      trips: {
        plannedOrAssigned: planned + assignedTrips,
        planned,
        assigned: assignedTrips,
        unassigned: unassignedTrips,
        inProgress: inProgressTrips,
        delayed: delayedTrips,
        completed: completedTrips,
        cancelled: cancelledTrips,
      },
      gps: {
        connectedDevices,
        disconnectedDevices,
        unassignedDevices,
        lastKnownVehicles,
        staleTelemetry,
        vehiclesWithoutLocation,
        unconfiguredVehicles,
      },
      completeness: {
        completeCount,
        partialCount,
        incompleteCount,
        pendingVerificationCount,
        regulatoryAlertsCount,
      },
      dataClassification: {
        activeDataMode,
        dataMode,
        productionVehicles,
        productionRecordsTotal,
        productionRecordsByCategory: prodByCat,
        demonstrationVehicles,
        demonstrationRecordsTotal,
        simulatedTelemetryEventsCount: demoTelemetryCount,
        demonstrationAnalytics: {
          alertsOpen: openDemoAlerts,
          alertsCritical: criticalDemoAlerts,
          fuelCostLast30Days: Number((fuelDemoAgg._sum.costAmount ?? 0).toFixed(2)),
          maintenanceCostLast30Days: Number((maintDemoAgg._sum.totalCost ?? 0).toFixed(2)),
        },
      },
      alerts: {
        open: isDemoOnly ? openDemoAlerts : openProdAlerts,
        critical: isDemoOnly ? criticalDemoAlerts : criticalProdAlerts,
      },
      fuelLast30Days: {
        totalLiters: Number(
          (isDemoOnly ? (fuelDemoAgg._sum.liters ?? 0) : (fuelProdAgg._sum.liters ?? 0)).toFixed(
            2,
          ),
        ),
        totalCost: Number(
          (isDemoOnly
            ? (fuelDemoAgg._sum.costAmount ?? 0)
            : (fuelProdAgg._sum.costAmount ?? 0)
          ).toFixed(2),
        ),
        containsEstimatedData: estimatedProdFuelCount > 0,
      },
      maintenanceLast30Days: {
        totalCost: Number(
          (isDemoOnly
            ? (maintDemoAgg._sum.totalCost ?? 0)
            : (maintProdAgg._sum.totalCost ?? 0)
          ).toFixed(2),
        ),
        upcomingSchedulesCount: isDemoOnly ? upcomingDemoSchedules : upcomingProdSchedules,
      },
    };
  }
}

export function resolveDataModeClassification(
  productionRecordsTotal: number,
  demonstrationRecordsTotal: number,
): {
  dataMode: 'EMPTY' | 'PRODUCTION' | 'DEMO' | 'MIXED';
  activeDataMode: 'EMPTY' | 'PRODUCTION_ONLY' | 'DEMO_ONLY' | 'MIXED_ISOLATED';
} {
  if (productionRecordsTotal === 0 && demonstrationRecordsTotal === 0) {
    return { dataMode: 'EMPTY', activeDataMode: 'EMPTY' };
  }
  if (demonstrationRecordsTotal > 0 && productionRecordsTotal > 0) {
    return { dataMode: 'MIXED', activeDataMode: 'MIXED_ISOLATED' };
  }
  if (demonstrationRecordsTotal > 0) {
    return { dataMode: 'DEMO', activeDataMode: 'DEMO_ONLY' };
  }
  return { dataMode: 'PRODUCTION', activeDataMode: 'PRODUCTION_ONLY' };
}
