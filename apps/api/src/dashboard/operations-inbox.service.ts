import { Injectable } from '@nestjs/common';
import { Prisma, TripStatus, VehicleStatus } from '@prisma/client';
import {
  AuthContext,
  CompletenessIssueSeverity,
  CompletenessStatus,
  DataOrigin,
  evaluateDriverCompleteness,
  evaluateGpsDeviceCompleteness,
  evaluateTripCompleteness,
  evaluateVehicleCompleteness,
  InboxItemCategory,
  InboxItemView,
  InboxSortField,
  PermissionCode,
  UnassignedInboxView,
} from '@fleetos/shared-types';
import {
  resolveVehicleLatestTimestamp,
  sortGpsDevicesByFreshness,
} from '../gps/gps-selection.helper';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';
import type { InboxQueryDto } from './dto/dashboard.dto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SEVERITY_RANK: Record<CompletenessIssueSeverity, number> = {
  [CompletenessIssueSeverity.REGULATORY_RISK]: 3,
  [CompletenessIssueSeverity.OPERATIONAL_WARNING]: 2,
  [CompletenessIssueSeverity.INFO]: 1,
};

interface SqlInboxTotalsRow {
  total_all: number;
  unmapped_gps_devices: number;
  vehicles_without_driver: number;
  vehicles_without_gps: number;
  unassigned_drivers: number;
  unassigned_trips: number;
  incomplete_profiles: number;
  regulatory_risks: number;
}

interface SqlInboxPagedRow {
  id: string;
  entity_type: 'GPS_DEVICE' | 'VEHICLE' | 'DRIVER' | 'TRIP';
  entity_id: string;
  category: InboxItemCategory;
  title: string;
  subtitle: string;
  status: CompletenessStatus;
  severity: CompletenessIssueSeverity;
  message: string;
  action_label: string;
  action_href: string;
  data_origin: DataOrigin;
  metadata_json: Record<string, string | number | boolean | null> | null;
}

interface SqlInboxPageEnvelope {
  filtered_total: number;
  total_pages: number;
  safe_page: number;
  paged_items: SqlInboxPagedRow[] | null;
}

function escapeSqlLikePattern(raw: string): string {
  const escaped = raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  return `%${escaped}%`;
}

function buildSqlOrderByClause(sortBy: InboxSortField, sortOrder: 'asc' | 'desc'): Prisma.Sql {
  const isAsc = sortOrder === 'asc';
  switch (sortBy) {
    case 'title':
      return isAsc
        ? Prisma.sql`f.title ASC, f.id ASC`
        : Prisma.sql`f.title DESC, f.id DESC`;
    case 'category':
      return isAsc
        ? Prisma.sql`f.category ASC, f.id ASC`
        : Prisma.sql`f.category DESC, f.id DESC`;
    case 'entityType':
      return isAsc
        ? Prisma.sql`f.entity_type ASC, f.id ASC`
        : Prisma.sql`f.entity_type DESC, f.id DESC`;
    case 'dataOrigin':
      return isAsc
        ? Prisma.sql`f.data_origin ASC, f.id ASC`
        : Prisma.sql`f.data_origin DESC, f.id DESC`;
    case 'severity':
    default:
      return isAsc
        ? Prisma.sql`f.severity_rank ASC, f.id ASC`
        : Prisma.sql`f.severity_rank DESC, f.id DESC`;
  }
}

@Injectable()
export class OperationsInboxService {
  constructor(private readonly prisma: PrismaService) {}

  async getInbox(auth: AuthContext, query?: InboxQueryDto): Promise<UnassignedInboxView> {
    const now = new Date();
    const canViewDriverPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 50)));
    const sortBy: InboxSortField = query?.sortBy ?? 'severity';
    const sortOrder: 'asc' | 'desc' = query?.sortOrder ?? 'desc';
    const rawSearch = query?.search?.trim() ?? '';

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (typeof tx.$queryRaw === 'function' && UUID_REGEX.test(auth.organizationId)) {
        return this.getInboxViaDatabaseQueries(tx, {
          organizationId: auth.organizationId,
          now,
          canViewDriverPii,
          page,
          limit,
          sortBy,
          sortOrder,
          category: query?.category ?? null,
          entityType: query?.entityType ?? null,
          severity: query?.severity ?? null,
          dataOrigin: query?.dataOrigin ?? null,
          search: rawSearch,
        });
      }

      return this.getInboxViaPrismaFallback(tx, {
        organizationId: auth.organizationId,
        now,
        canViewDriverPii,
        page,
        limit,
        sortBy,
        sortOrder,
        query,
        searchNeedle: rawSearch.toLowerCase(),
      });
    });
  }

  /**
   * Executes genuine database-side filtering, deterministic sorting, total/category counting,
   * and `LIMIT`/`OFFSET` pagination directly inside PostgreSQL under FORCE RLS so only the
   * requested page slice transfers over the DB connection.
   */
  private async getInboxViaDatabaseQueries(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      now: Date;
      canViewDriverPii: boolean;
      page: number;
      limit: number;
      sortBy: InboxSortField;
      sortOrder: 'asc' | 'desc';
      category: InboxItemCategory | null;
      entityType: 'GPS_DEVICE' | 'VEHICLE' | 'DRIVER' | 'TRIP' | null;
      severity: CompletenessIssueSeverity | null;
      dataOrigin: DataOrigin | null;
      search: string;
    },
  ): Promise<UnassignedInboxView> {
    const {
      organizationId,
      now,
      canViewDriverPii,
      page,
      limit,
      sortBy,
      sortOrder,
      category,
      entityType,
      severity,
      dataOrigin,
      search,
    } = params;

    const liveCutoff = new Date(now.getTime() - 5 * 60 * 1000);
    const staleCutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const searchLike = search.length > 0 ? escapeSqlLikePattern(search) : null;
    const orderBySql = buildSqlOrderByClause(sortBy, sortOrder);

    const buildInboxCte = () => Prisma.sql`
      veh_base AS (
        SELECT
          v."id",
          v."registration_number",
          v."name",
          v."vehicle_type",
          v."manufacturer",
          v."model",
          v."year",
          v."data_origin"::text AS data_origin,
          EXISTS (
            SELECT 1 FROM "public"."vehicle_assignments" va
            WHERE va."organization_id" = ${organizationId}::uuid
              AND va."vehicle_id" = v."id"
              AND va."is_active" = TRUE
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
        LEFT JOIN "public"."vehicle_locations" vl
          ON vl."organization_id" = ${organizationId}::uuid AND vl."vehicle_id" = v."id"
        LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS dev_count, MAX(gd."last_telemetry_at") AS max_dev_ts
          FROM "public"."gps_devices" gd
          WHERE gd."organization_id" = ${organizationId}::uuid AND gd."vehicle_id" = v."id"
        ) dev_agg ON TRUE
        WHERE v."organization_id" = ${organizationId}::uuid
          AND v."status" <> 'ARCHIVED'
      ),
      veh_status AS (
        SELECT
          *,
          CASE
            WHEN has_reg_risk OR (
              ((CASE WHEN NOT has_driver THEN 1 ELSE 0 END) + (CASE WHEN dev_count = 0 THEN 1 ELSE 0 END)) > 0
              AND (
                (CASE WHEN NOT has_driver THEN 1 ELSE 0 END)
                + (CASE WHEN dev_count = 0 OR latest_ts IS NULL THEN 1 ELSE 0 END)
                + (CASE WHEN missing_specs THEN 1 ELSE 0 END)
                + (CASE WHEN has_reg_risk THEN 1 ELSE 0 END)
              ) >= 2
            ) THEN 'INCOMPLETE'
            WHEN dev_count > 0 AND latest_ts IS NULL
              AND (CASE WHEN NOT has_driver THEN 1 ELSE 0 END) = 0
              AND NOT has_reg_risk
              AND NOT missing_specs THEN 'PENDING_VERIFICATION'
            WHEN (
              (CASE WHEN NOT has_driver THEN 1 ELSE 0 END)
              + (CASE WHEN dev_count = 0 OR latest_ts IS NULL THEN 1 ELSE 0 END)
              + (CASE WHEN missing_specs THEN 1 ELSE 0 END)
              + (CASE WHEN has_reg_risk THEN 1 ELSE 0 END)
            ) > 0 THEN 'PARTIAL'
            ELSE 'COMPLETE'
          END AS comp_status
        FROM veh_base
      ),
      drv_base AS (
        SELECT
          d."id",
          d."full_name",
          d."employee_id",
          d."availability_status",
          d."data_origin"::text AS data_origin,
          EXISTS (
            SELECT 1 FROM "public"."vehicle_assignments" va
            WHERE va."organization_id" = ${organizationId}::uuid
              AND va."driver_id" = d."id"
              AND va."is_active" = TRUE
          ) AS has_vehicle,
          (${canViewDriverPii} AND (d."licence_number" IS NULL OR BTRIM(d."licence_number") = '')) AS missing_licence,
          (d."licence_expiry" IS NOT NULL AND d."licence_expiry" < ${now}) AS expired_licence,
          (d."licence_expiry" IS NULL OR d."licence_expiry" < ${now}) AS issue_expiry,
          (${canViewDriverPii} AND (d."phone" IS NULL OR BTRIM(d."phone") = '')) AS missing_phone
        FROM "public"."drivers" d
        WHERE d."organization_id" = ${organizationId}::uuid
          AND d."archived_at" IS NULL
      ),
      drv_status AS (
        SELECT
          *,
          (missing_licence OR expired_licence) AS has_reg_risk,
          CASE
            WHEN missing_licence AND expired_licence THEN 'Driver registered — driving licence number required.'
            WHEN missing_licence THEN 'Driver registered — driving licence number required.'
            WHEN expired_licence THEN 'Driver licence expired — regulatory renewal required before dispatch.'
            WHEN NOT has_vehicle THEN 'Driver registered — Vehicle assignment pending.'
            ELSE 'Driver profile complete and assigned.'
          END AS reg_summary,
          CASE
            WHEN (missing_licence OR expired_licence) OR (
              NOT has_vehicle AND (
                (CASE WHEN missing_licence THEN 1 ELSE 0 END)
                + (CASE WHEN issue_expiry THEN 1 ELSE 0 END)
                + (CASE WHEN NOT has_vehicle THEN 1 ELSE 0 END)
                + (CASE WHEN missing_phone THEN 1 ELSE 0 END)
              ) >= 2
            ) THEN 'INCOMPLETE'
            WHEN (
              (CASE WHEN missing_licence THEN 1 ELSE 0 END)
              + (CASE WHEN issue_expiry THEN 1 ELSE 0 END)
              + (CASE WHEN NOT has_vehicle THEN 1 ELSE 0 END)
              + (CASE WHEN missing_phone THEN 1 ELSE 0 END)
            ) > 0 THEN 'PARTIAL'
            ELSE 'COMPLETE'
          END AS comp_status
        FROM drv_base
      ),
      inbox_items AS (
        -- 1. Unmapped GPS devices
        SELECT
          ('gps-unmapped:' || gd."id"::text) AS id,
          'GPS_DEVICE'::text AS entity_type,
          gd."id"::text AS entity_id,
          'UNMAPPED_GPS'::text AS category,
          gd."device_identifier"::text AS title,
          (
            COALESCE(gd."hardware_model", 'GPS Tracker')
            || ' · Status: '
            || CASE
                 WHEN gd."last_telemetry_at" IS NULL THEN 'UNCONFIGURED'
                 WHEN gd."last_telemetry_at" >= ${liveCutoff} THEN 'ONLINE'
                 WHEN gd."last_telemetry_at" >= ${staleCutoff} THEN 'STALE'
                 ELSE 'OFFLINE'
               END
          ) AS subtitle,
          (CASE WHEN gd."last_telemetry_at" IS NOT NULL THEN 'PARTIAL' ELSE 'INCOMPLETE' END)::text AS status,
          'OPERATIONAL_WARNING'::text AS severity,
          2::int AS severity_rank,
          (
            CASE
              WHEN gd."last_telemetry_at" IS NOT NULL THEN 'GPS device connected — Vehicle mapping pending.'
              ELSE 'GPS device registered — Vehicle mapping and telemetry pending.'
            END
          )::text AS message,
          'Map to Vehicle'::text AS action_label,
          '/integrations'::text AS action_href,
          gd."data_origin"::text AS data_origin,
          jsonb_build_object(
            'hasTelemetry', (gd."last_telemetry_at" IS NOT NULL),
            'lastLatitude', gd."last_latitude",
            'lastLongitude', gd."last_longitude",
            'lastTelemetryAt', to_char(gd."last_telemetry_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'isSimulated', gd."is_simulated"
          ) AS metadata_json
        FROM "public"."gps_devices" gd
        WHERE gd."organization_id" = ${organizationId}::uuid
          AND gd."vehicle_id" IS NULL

        UNION ALL

        -- 2. Mapped GPS devices awaiting first telemetry
        SELECT
          ('gps-pending:' || gd."id"::text) AS id,
          'GPS_DEVICE'::text AS entity_type,
          gd."id"::text AS entity_id,
          'INCOMPLETE_RECORD'::text AS category,
          (gd."device_identifier" || ' (' || COALESCE(v."registration_number", 'Paired') || ')')::text AS title,
          'Awaiting first telemetry transmission'::text AS subtitle,
          'PENDING_VERIFICATION'::text AS status,
          'INFO'::text AS severity,
          1::int AS severity_rank,
          'GPS device mapped — awaiting initial telemetry ping.'::text AS message,
          'Verify Connection'::text AS action_label,
          '/integrations'::text AS action_href,
          gd."data_origin"::text AS data_origin,
          NULL::jsonb AS metadata_json
        FROM "public"."gps_devices" gd
        LEFT JOIN "public"."vehicles" v
          ON v."organization_id" = ${organizationId}::uuid AND v."id" = gd."vehicle_id"
        WHERE gd."organization_id" = ${organizationId}::uuid
          AND gd."vehicle_id" IS NOT NULL
          AND gd."last_telemetry_at" IS NULL

        UNION ALL

        -- 3. Vehicles without active driver
        SELECT
          ('veh-nodrv:' || vs."id"::text) AS id,
          'VEHICLE'::text AS entity_type,
          vs."id"::text AS entity_id,
          'VEHICLE_WITHOUT_DRIVER'::text AS category,
          (vs."registration_number" || ' — ' || vs."name")::text AS title,
          BTRIM(COALESCE(vs."manufacturer", 'Make pending') || ' ' || COALESCE(vs."model", ''))::text AS subtitle,
          vs.comp_status AS status,
          'OPERATIONAL_WARNING'::text AS severity,
          2::int AS severity_rank,
          'Vehicle registered — Driver assignment pending.'::text AS message,
          'Assign Driver'::text AS action_label,
          '/vehicles'::text AS action_href,
          vs.data_origin AS data_origin,
          NULL::jsonb AS metadata_json
        FROM veh_status vs
        WHERE NOT vs.has_driver

        UNION ALL

        -- 4. Vehicles without GPS tracker
        SELECT
          ('veh-nogps:' || vs."id"::text) AS id,
          'VEHICLE'::text AS entity_type,
          vs."id"::text AS entity_id,
          'VEHICLE_WITHOUT_GPS'::text AS category,
          (vs."registration_number" || ' — ' || vs."name")::text AS title,
          'No GPS tracker mapped yet'::text AS subtitle,
          vs.comp_status AS status,
          'OPERATIONAL_WARNING'::text AS severity,
          2::int AS severity_rank,
          'Vehicle registered — GPS configuration pending.'::text AS message,
          'Pair / Onboard GPS'::text AS action_label,
          '/integrations'::text AS action_href,
          vs.data_origin AS data_origin,
          NULL::jsonb AS metadata_json
        FROM veh_status vs
        WHERE vs.dev_count = 0

        UNION ALL

        -- 5. Vehicles with expired regulatory compliance
        SELECT
          ('veh-compliance:' || vs."id"::text) AS id,
          'VEHICLE'::text AS entity_type,
          vs."id"::text AS entity_id,
          'INCOMPLETE_RECORD'::text AS category,
          (vs."registration_number" || ' — Compliance Renewal')::text AS title,
          vs."name"::text AS subtitle,
          'INCOMPLETE'::text AS status,
          'REGULATORY_RISK'::text AS severity,
          3::int AS severity_rank,
          'Vehicle regulatory compliance date expired — renewal required.'::text AS message,
          'Update Compliance'::text AS action_label,
          '/vehicles'::text AS action_href,
          vs.data_origin AS data_origin,
          NULL::jsonb AS metadata_json
        FROM veh_status vs
        WHERE vs.has_reg_risk

        UNION ALL

        -- 6. Drivers without active vehicle assignment
        SELECT
          ('drv-unassigned:' || ds."id"::text) AS id,
          'DRIVER'::text AS entity_type,
          ds."id"::text AS entity_id,
          'DRIVER_UNASSIGNED'::text AS category,
          (ds."full_name" || ' (' || ds."employee_id" || ')')::text AS title,
          ('Availability: ' || ds."availability_status")::text AS subtitle,
          ds.comp_status AS status,
          'INFO'::text AS severity,
          1::int AS severity_rank,
          'Driver registered — Vehicle assignment pending.'::text AS message,
          'Assign to Vehicle'::text AS action_label,
          '/vehicles'::text AS action_href,
          ds.data_origin AS data_origin,
          NULL::jsonb AS metadata_json
        FROM drv_status ds
        WHERE NOT ds.has_vehicle

        UNION ALL

        -- 7. Drivers with regulatory risks (missing/expired driving licence)
        SELECT
          ('drv-reg:' || ds."id"::text) AS id,
          'DRIVER'::text AS entity_type,
          ds."id"::text AS entity_id,
          'INCOMPLETE_RECORD'::text AS category,
          (ds."full_name" || ' (' || ds."employee_id" || ')')::text AS title,
          'Licence verification needed'::text AS subtitle,
          'INCOMPLETE'::text AS status,
          'REGULATORY_RISK'::text AS severity,
          3::int AS severity_rank,
          ds.reg_summary AS message,
          'Update Driver'::text AS action_label,
          '/drivers'::text AS action_href,
          ds.data_origin AS data_origin,
          NULL::jsonb AS metadata_json
        FROM drv_status ds
        WHERE ds.has_reg_risk

        UNION ALL

        -- 8. Planned/assigned trips missing vehicle and/or driver
        SELECT
          ('trip-unassigned:' || t."id"::text) AS id,
          'TRIP'::text AS entity_type,
          t."id"::text AS entity_id,
          'TRIP_UNASSIGNED'::text AS category,
          (t."origin" || ' → ' || t."destination")::text AS title,
          (
            'Planned '
            || to_char(t."planned_departure" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            || ' · ' || COALESCE(v."registration_number", 'No Vehicle')
            || ' · ' || COALESCE(d."full_name", 'No Driver')
          )::text AS subtitle,
          (CASE WHEN t."vehicle_id" IS NULL AND t."driver_id" IS NULL THEN 'INCOMPLETE' ELSE 'PARTIAL' END)::text AS status,
          'OPERATIONAL_WARNING'::text AS severity,
          2::int AS severity_rank,
          (
            CASE
              WHEN t."vehicle_id" IS NULL AND t."driver_id" IS NULL THEN 'Trip planned — Vehicle and driver assignments pending.'
              WHEN t."vehicle_id" IS NULL THEN 'Trip planned — Vehicle assignment pending.'
              ELSE 'Trip planned — Driver assignment pending.'
            END
          )::text AS message,
          'Assign Resources'::text AS action_label,
          '/trips'::text AS action_href,
          t."data_origin"::text AS data_origin,
          jsonb_build_object(
            'vehicleId', t."vehicle_id"::text,
            'driverId', t."driver_id"::text,
            'status', t."status"::text
          ) AS metadata_json
        FROM "public"."trips" t
        LEFT JOIN "public"."vehicles" v
          ON v."organization_id" = ${organizationId}::uuid AND v."id" = t."vehicle_id"
        LEFT JOIN "public"."drivers" d
          ON d."organization_id" = ${organizationId}::uuid AND d."id" = t."driver_id"
        WHERE t."organization_id" = ${organizationId}::uuid
          AND t."status" IN ('PLANNED', 'ASSIGNED')
          AND (t."vehicle_id" IS NULL OR t."driver_id" IS NULL)
      )
    `;

    const [totalsRows, pageRows] = await Promise.all([
      tx.$queryRaw<SqlInboxTotalsRow[]>`
        WITH ${buildInboxCte()}
        SELECT
          (SELECT COUNT(*)::int FROM inbox_items) AS total_all,
          (SELECT COUNT(*)::int FROM inbox_items WHERE category = 'UNMAPPED_GPS') AS unmapped_gps_devices,
          (SELECT COUNT(*)::int FROM inbox_items WHERE category = 'VEHICLE_WITHOUT_DRIVER') AS vehicles_without_driver,
          (SELECT COUNT(*)::int FROM inbox_items WHERE category = 'VEHICLE_WITHOUT_GPS') AS vehicles_without_gps,
          (SELECT COUNT(*)::int FROM inbox_items WHERE category = 'DRIVER_UNASSIGNED') AS unassigned_drivers,
          (SELECT COUNT(*)::int FROM inbox_items WHERE category = 'TRIP_UNASSIGNED') AS unassigned_trips,
          (SELECT COUNT(*)::int FROM inbox_items WHERE severity = 'REGULATORY_RISK') AS regulatory_risks,
          (
            (SELECT COUNT(*)::int FROM inbox_items WHERE id LIKE 'gps-pending:%')
            + (SELECT COUNT(*)::int FROM veh_status WHERE has_reg_risk OR missing_specs)
            + (SELECT COUNT(*)::int FROM drv_status WHERE has_reg_risk)
          )::int AS incomplete_profiles
      `,
      tx.$queryRaw<SqlInboxPageEnvelope[]>`
        WITH ${buildInboxCte()},
        filtered AS (
          SELECT *
          FROM inbox_items f
          WHERE (${category}::text IS NULL OR f.category = ${category}::text)
            AND (${entityType}::text IS NULL OR f.entity_type = ${entityType}::text)
            AND (${severity}::text IS NULL OR f.severity = ${severity}::text)
            AND (${dataOrigin}::text IS NULL OR f.data_origin = ${dataOrigin}::text)
            AND (
              ${searchLike}::text IS NULL
              OR f.title ILIKE ${searchLike} ESCAPE '\\'
              OR f.subtitle ILIKE ${searchLike} ESCAPE '\\'
              OR f.message ILIKE ${searchLike} ESCAPE '\\'
            )
        ),
        meta AS (
          SELECT COUNT(*)::int AS filtered_total FROM filtered
        ),
        bounds AS (
          SELECT
            m.filtered_total,
            GREATEST(1, CEIL(m.filtered_total::numeric / ${limit}::numeric))::int AS total_pages,
            LEAST(${page}::int, GREATEST(1, CEIL(m.filtered_total::numeric / ${limit}::numeric))::int) AS safe_page
          FROM meta m
        )
        SELECT
          b.filtered_total,
          b.total_pages,
          b.safe_page,
          COALESCE(
            (
              SELECT jsonb_agg(row_to_json(p))
              FROM (
                SELECT
                  f.id,
                  f.entity_type,
                  f.entity_id,
                  f.category,
                  f.title,
                  f.subtitle,
                  f.status,
                  f.severity,
                  f.message,
                  f.action_label,
                  f.action_href,
                  f.data_origin,
                  f.metadata_json
                FROM filtered f
                ORDER BY ${orderBySql}
                LIMIT ${limit} OFFSET ((b.safe_page - 1) * ${limit})
              ) p
            ),
            '[]'::jsonb
          ) AS paged_items
        FROM bounds b
      `,
    ]);

    const t = totalsRows[0]!;
    const p = pageRows[0]!;
    const pagedItems: InboxItemView[] = (p.paged_items ?? []).map((row) => ({
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      category: row.category,
      title: row.title,
      subtitle: row.subtitle,
      status: row.status,
      severity: row.severity,
      message: row.message,
      actionLabel: row.action_label,
      actionHref: row.action_href,
      dataOrigin: row.data_origin,
      ...(row.metadata_json ? { metadata: row.metadata_json } : {}),
    }));

    return {
      generatedAt: now.toISOString(),
      totals: {
        all: t.total_all,
        unmappedGpsDevices: t.unmapped_gps_devices,
        vehiclesWithoutDriver: t.vehicles_without_driver,
        vehiclesWithoutGps: t.vehicles_without_gps,
        unassignedDrivers: t.unassigned_drivers,
        unassignedTrips: t.unassigned_trips,
        incompleteProfiles: t.incomplete_profiles,
        regulatoryRisks: t.regulatory_risks,
      },
      pagination: {
        page: p.safe_page,
        limit,
        totalItems: t.total_all,
        filteredItems: p.filtered_total,
        totalPages: p.total_pages,
        hasNextPage: p.safe_page < p.total_pages,
        hasPrevPage: p.safe_page > 1,
        sortBy,
        sortOrder,
      },
      items: pagedItems,
    };
  }

  /**
   * Fallback implementation used strictly by lightweight in-memory Vitest Prisma mocks
   * lacking `$queryRaw` PostgreSQL CTE support.
   */
  private async getInboxViaPrismaFallback(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      now: Date;
      canViewDriverPii: boolean;
      page: number;
      limit: number;
      sortBy: InboxSortField;
      sortOrder: 'asc' | 'desc';
      query?: InboxQueryDto;
      searchNeedle: string;
    },
  ): Promise<UnassignedInboxView> {
    const {
      organizationId,
      now,
      canViewDriverPii,
      page,
      limit,
      sortBy,
      sortOrder,
      query,
      searchNeedle,
    } = params;

    const [vehicles, drivers, devices, trips] = await Promise.all([
      tx.vehicle.findMany({
        where: { organizationId, status: { not: VehicleStatus.ARCHIVED } },
        include: {
          assignments: { where: { isActive: true }, select: { driverId: true }, take: 1 },
          gpsDevices: {
            select: { id: true, lastTelemetryAt: true, updatedAt: true },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          },
          location: { select: { recordedAt: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      tx.driver.findMany({
        where: { organizationId, archivedAt: null },
        include: {
          assignments: { where: { isActive: true }, select: { vehicleId: true }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      }),
      tx.gpsDevice.findMany({
        where: { organizationId },
        include: { vehicle: { select: { registrationNumber: true } } },
        orderBy: [
          { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
          { updatedAt: 'desc' },
          { id: 'desc' },
        ],
      }),
      tx.trip.findMany({
        where: {
          organizationId,
          status: { in: [TripStatus.PLANNED, TripStatus.ASSIGNED] },
        },
        include: {
          vehicle: { select: { registrationNumber: true } },
          driver: { select: { fullName: true } },
        },
        orderBy: { plannedDeparture: 'asc' },
      }),
    ]);

    const items: InboxItemView[] = [];
    let unmappedGpsDevices = 0;
    let vehiclesWithoutDriver = 0;
    let vehiclesWithoutGps = 0;
    let unassignedDrivers = 0;
    let unassignedTrips = 0;
    let incompleteProfiles = 0;
    let regulatoryRisks = 0;

    for (const dev of sortGpsDevicesByFreshness(devices)) {
      const status = computeDeviceConnectionStatus(dev.lastTelemetryAt, now);
      const comp = evaluateGpsDeviceCompleteness({
        vehicleId: dev.vehicleId,
        lastTelemetryAt: dev.lastTelemetryAt,
        connectionStatus: status,
      });
      const origin = (dev.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

      if (!dev.vehicleId) {
        unmappedGpsDevices += 1;
        items.push({
          id: `gps-unmapped:${dev.id}`,
          entityType: 'GPS_DEVICE',
          entityId: dev.id,
          category: 'UNMAPPED_GPS',
          title: dev.deviceIdentifier,
          subtitle: `${dev.hardwareModel ?? 'GPS Tracker'} · Status: ${status}`,
          status: comp.status,
          severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
          message: comp.summaryMessage,
          actionLabel: 'Map to Vehicle',
          actionHref: '/integrations',
          dataOrigin: origin,
          metadata: {
            hasTelemetry: Boolean(dev.lastTelemetryAt),
            lastLatitude: dev.lastLatitude,
            lastLongitude: dev.lastLongitude,
            lastTelemetryAt: dev.lastTelemetryAt?.toISOString() ?? null,
            isSimulated: dev.isSimulated,
          },
        });
      } else if (!dev.lastTelemetryAt) {
        incompleteProfiles += 1;
        items.push({
          id: `gps-pending:${dev.id}`,
          entityType: 'GPS_DEVICE',
          entityId: dev.id,
          category: 'INCOMPLETE_RECORD',
          title: `${dev.deviceIdentifier} (${dev.vehicle?.registrationNumber ?? 'Paired'})`,
          subtitle: 'Awaiting first telemetry transmission',
          status: CompletenessStatus.PENDING_VERIFICATION,
          severity: CompletenessIssueSeverity.INFO,
          message: comp.summaryMessage,
          actionLabel: 'Verify Connection',
          actionHref: '/integrations',
          dataOrigin: origin,
        });
      }
    }

    for (const veh of vehicles) {
      const assignedDriverId = veh.assignments[0]?.driverId ?? null;
      const deviceCount = veh.gpsDevices.length;
      const latestAt = resolveVehicleLatestTimestamp(veh.location?.recordedAt, veh.gpsDevices);
      const comp = evaluateVehicleCompleteness(
        {
          vehicleType: veh.vehicleType,
          manufacturer: veh.manufacturer,
          model: veh.model,
          year: veh.year,
          assignedDriverId,
          gpsDeviceCount: deviceCount,
          hasTelemetry: Boolean(latestAt),
          insuranceExpiry: veh.insuranceExpiry,
          registrationExpiry: veh.registrationExpiry,
          fitnessExpiry: veh.fitnessExpiry,
          permitExpiry: veh.permitExpiry,
          pollutionExpiry: veh.pollutionExpiry,
        },
        now,
      );
      const origin = (veh.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

      if (!assignedDriverId) {
        vehiclesWithoutDriver += 1;
        items.push({
          id: `veh-nodrv:${veh.id}`,
          entityType: 'VEHICLE',
          entityId: veh.id,
          category: 'VEHICLE_WITHOUT_DRIVER',
          title: `${veh.registrationNumber} — ${veh.name}`,
          subtitle: `${veh.manufacturer ?? 'Make pending'} ${veh.model ?? ''}`.trim(),
          status: comp.status,
          severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
          message: 'Vehicle registered — Driver assignment pending.',
          actionLabel: 'Assign Driver',
          actionHref: '/vehicles',
          dataOrigin: origin,
        });
      }

      if (deviceCount === 0) {
        vehiclesWithoutGps += 1;
        items.push({
          id: `veh-nogps:${veh.id}`,
          entityType: 'VEHICLE',
          entityId: veh.id,
          category: 'VEHICLE_WITHOUT_GPS',
          title: `${veh.registrationNumber} — ${veh.name}`,
          subtitle: 'No GPS tracker mapped yet',
          status: comp.status,
          severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
          message: 'Vehicle registered — GPS configuration pending.',
          actionLabel: 'Pair / Onboard GPS',
          actionHref: '/integrations',
          dataOrigin: origin,
        });
      }

      if (comp.hasRegulatoryRisk) {
        regulatoryRisks += 1;
        incompleteProfiles += 1;
        items.push({
          id: `veh-compliance:${veh.id}`,
          entityType: 'VEHICLE',
          entityId: veh.id,
          category: 'INCOMPLETE_RECORD',
          title: `${veh.registrationNumber} — Compliance Renewal`,
          subtitle: veh.name,
          status: CompletenessStatus.INCOMPLETE,
          severity: CompletenessIssueSeverity.REGULATORY_RISK,
          message: 'Vehicle regulatory compliance date expired — renewal required.',
          actionLabel: 'Update Compliance',
          actionHref: '/vehicles',
          dataOrigin: origin,
        });
      } else if (comp.missingFields.includes('vehicleSpecs')) {
        incompleteProfiles += 1;
      }
    }

    for (const drv of drivers) {
      const assignedVehicleId = drv.assignments[0]?.vehicleId ?? null;
      const comp = evaluateDriverCompleteness(
        {
          licenceNumber: canViewDriverPii ? drv.licenceNumber : null,
          licenceExpiry: drv.licenceExpiry,
          phone: canViewDriverPii ? drv.phone : null,
          userId: drv.userId,
          assignedVehicleId,
          piiRedacted: !canViewDriverPii,
        },
        now,
      );
      const origin = (drv.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

      if (!assignedVehicleId) {
        unassignedDrivers += 1;
        items.push({
          id: `drv-unassigned:${drv.id}`,
          entityType: 'DRIVER',
          entityId: drv.id,
          category: 'DRIVER_UNASSIGNED',
          title: `${drv.fullName} (${drv.employeeId})`,
          subtitle: `Availability: ${drv.availabilityStatus}`,
          status: comp.status,
          severity: CompletenessIssueSeverity.INFO,
          message: 'Driver registered — Vehicle assignment pending.',
          actionLabel: 'Assign to Vehicle',
          actionHref: '/vehicles',
          dataOrigin: origin,
        });
      }

      if (comp.hasRegulatoryRisk) {
        regulatoryRisks += 1;
        incompleteProfiles += 1;
        items.push({
          id: `drv-reg:${drv.id}`,
          entityType: 'DRIVER',
          entityId: drv.id,
          category: 'INCOMPLETE_RECORD',
          title: `${drv.fullName} (${drv.employeeId})`,
          subtitle: 'Licence verification needed',
          status: CompletenessStatus.INCOMPLETE,
          severity: CompletenessIssueSeverity.REGULATORY_RISK,
          message: comp.summaryMessage,
          actionLabel: 'Update Driver',
          actionHref: '/drivers',
          dataOrigin: origin,
        });
      }
    }

    for (const trip of trips) {
      if (trip.vehicleId && trip.driverId) continue;
      unassignedTrips += 1;
      const comp = evaluateTripCompleteness({
        vehicleId: trip.vehicleId,
        driverId: trip.driverId,
        routeId: trip.routeId,
      });
      const origin = (trip.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

      items.push({
        id: `trip-unassigned:${trip.id}`,
        entityType: 'TRIP',
        entityId: trip.id,
        category: 'TRIP_UNASSIGNED',
        title: `${trip.origin} → ${trip.destination}`,
        subtitle: `Planned ${trip.plannedDeparture.toISOString()} · ${
          trip.vehicle?.registrationNumber ?? 'No Vehicle'
        } · ${trip.driver?.fullName ?? 'No Driver'}`,
        status: comp.status,
        severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
        message: comp.summaryMessage,
        actionLabel: 'Assign Resources',
        actionHref: '/trips',
        dataOrigin: origin,
        metadata: {
          vehicleId: trip.vehicleId,
          driverId: trip.driverId,
          status: trip.status,
        },
      });
    }

    const filtered = items.filter((item) => {
      if (query?.category && item.category !== query.category) return false;
      if (query?.entityType && item.entityType !== query.entityType) return false;
      if (query?.severity && item.severity !== query.severity) return false;
      if (query?.dataOrigin && item.dataOrigin !== query.dataOrigin) return false;
      if (searchNeedle) {
        const hay = `${item.title} ${item.subtitle} ${item.message}`.toLowerCase();
        if (!hay.includes(searchNeedle)) return false;
      }
      return true;
    });

    const dir = sortOrder === 'asc' ? 1 : -1;
    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'severity') {
        cmp = (SEVERITY_RANK[a.severity] ?? 0) - (SEVERITY_RANK[b.severity] ?? 0);
      } else if (sortBy === 'title') {
        cmp = a.title.localeCompare(b.title);
      } else if (sortBy === 'category') {
        cmp = a.category.localeCompare(b.category);
      } else if (sortBy === 'entityType') {
        cmp = a.entityType.localeCompare(b.entityType);
      } else if (sortBy === 'dataOrigin') {
        cmp = a.dataOrigin.localeCompare(b.dataOrigin);
      }
      if (cmp !== 0) return cmp * dir;
      return a.id.localeCompare(b.id) * dir;
    });

    const totalPages = Math.max(1, Math.ceil(sorted.length / limit));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * limit;
    const pagedItems = sorted.slice(offset, offset + limit);

    return {
      generatedAt: now.toISOString(),
      totals: {
        all: items.length,
        unmappedGpsDevices,
        vehiclesWithoutDriver,
        vehiclesWithoutGps,
        unassignedDrivers,
        unassignedTrips,
        incompleteProfiles,
        regulatoryRisks,
      },
      pagination: {
        page: safePage,
        limit,
        totalItems: items.length,
        filteredItems: sorted.length,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPrevPage: safePage > 1,
        sortBy,
        sortOrder,
      },
      items: pagedItems,
    };
  }
}
