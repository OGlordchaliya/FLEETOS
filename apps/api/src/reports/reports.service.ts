import { BadRequestException, Injectable } from '@nestjs/common';
import { Readable } from 'node:stream';
import { AlertType, VehicleStatus } from '@prisma/client';
import {
  AuthContext,
  ReportResponse,
  ReportRow,
  ReportType,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';
import { renderReportAsPdf } from './pdf-renderer';

export const MAX_REPORT_RANGE_DAYS = 366;

export function resolveMaxReportRows(): number {
  const raw = Number(process.env.REPORT_MAX_ROWS ?? 10_000);
  return Number.isFinite(raw) && raw >= 10 ? Math.min(Math.trunc(raw), 50_000) : 10_000;
}

export interface ReportFilterOptions {
  from?: string;
  to?: string;
  vehicleId?: string;
}

/**
 * Escapes CSV cell values per RFC 4180 and neutralizes spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatReportAsCsv(report: ReportResponse): string {
  const header = report.columns.map((c) => escapeCsvCell(c)).join(',');
  const lines = report.rows.map((row) =>
    report.columns.map((col) => escapeCsvCell(row[col])).join(','),
  );
  return [header, ...lines].join('\r\n');
}

/**
 * Streams RFC 4180 formula-safe CSV chunks incrementally so large exports avoid holding full CSV strings in RAM.
 */
export function createCsvReportStream(report: ReportResponse, batchSize = 50): Readable {
  const safeBatch = Math.max(1, Math.trunc(batchSize));
  let index = -1;
  return new Readable({
    read() {
      if (index === -1) {
        index = 0;
        const header = report.columns.map((c) => escapeCsvCell(c)).join(',');
        this.push(report.rows.length > 0 ? `${header}\r\n` : header);
        return;
      }
      if (index >= report.rows.length) {
        this.push(null);
        return;
      }
      const slice = report.rows.slice(index, index + safeBatch);
      const isLastBatch = index + safeBatch >= report.rows.length;
      const chunk = slice
        .map((row) => report.columns.map((col) => escapeCsvCell(row[col])).join(','))
        .join('\r\n');
      index += safeBatch;
      this.push(isLastBatch ? chunk : `${chunk}\r\n`);
    },
  });
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async generateReport(
    auth: AuthContext,
    reportType: ReportType,
    filters: ReportFilterOptions,
  ): Promise<ReportResponse> {
    const toDate = filters.to ? new Date(filters.to) : new Date();
    const fromDate = filters.from
      ? new Date(filters.from)
      : new Date(toDate.getTime() - 30 * 86400 * 1000);

    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
      throw new BadRequestException('Invalid report date range.');
    }
    if (toDate.getTime() - fromDate.getTime() > MAX_REPORT_RANGE_DAYS * 86400 * 1000) {
      throw new BadRequestException(
        `Report date range cannot exceed ${MAX_REPORT_RANGE_DAYS} days.`,
      );
    }

    const generatedAt = new Date().toISOString();
    const dateRange = { from: fromDate.toISOString(), to: toDate.toISOString() };
    const maxRows = resolveMaxReportRows();

    return this.prisma.runInTenantTransaction(
      auth.organizationId,
      async (tx): Promise<ReportResponse> => {
      switch (reportType) {
        case ReportType.FLEET_UTILIZATION: {
          const vehicles = await tx.vehicle.findMany({
            where: {
              organizationId: auth.organizationId,
              status: { not: VehicleStatus.ARCHIVED },
              ...(filters.vehicleId ? { id: filters.vehicleId } : {}),
            },
            include: {
              trips: {
                where: { plannedDeparture: { gte: fromDate, lte: toDate } },
                select: { distanceTravelledKm: true, status: true },
              },
            },
            take: maxRows,
          });

          const rows: ReportRow[] = vehicles.map((v) => ({
            registrationNumber: v.registrationNumber,
            vehicleName: v.name,
            status: v.status,
            odometerKm: v.odometerKm,
            tripCount: v.trips.length,
            distanceTravelledKm: Number(
              v.trips.reduce((sum, t) => sum + (t.distanceTravelledKm ?? 0), 0).toFixed(2),
            ),
          }));

          return {
            reportType,
            title: 'Fleet Utilization Report',
            generatedAt,
            dateRange,
            columns: [
              'registrationNumber',
              'vehicleName',
              'status',
              'odometerKm',
              'tripCount',
              'distanceTravelledKm',
            ],
            rows,
            summary: { vehicleCount: rows.length },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.TRIP_HISTORY: {
          const trips = await tx.trip.findMany({
            where: {
              organizationId: auth.organizationId,
              plannedDeparture: { gte: fromDate, lte: toDate },
              ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
            },
            include: {
              vehicle: { select: { registrationNumber: true } },
              driver: { select: { fullName: true } },
            },
            orderBy: { plannedDeparture: 'desc' },
            take: maxRows,
          });

          const rows: ReportRow[] = trips.map((t) => ({
            tripId: t.id,
            vehicleRegistration: t.vehicle?.registrationNumber ?? 'Unassigned',
            driverName: t.driver?.fullName ?? 'Unassigned',
            origin: t.origin,
            destination: t.destination,
            status: t.status,
            plannedDeparture: t.plannedDeparture.toISOString(),
            distanceTravelledKm: t.distanceTravelledKm ?? 0,
          }));

          return {
            reportType,
            title: 'Trip History Report',
            generatedAt,
            dateRange,
            columns: [
              'tripId',
              'vehicleRegistration',
              'driverName',
              'origin',
              'destination',
              'status',
              'plannedDeparture',
              'distanceTravelledKm',
            ],
            rows,
            summary: {
              totalTrips: rows.length,
              totalDistanceKm: Number(
                trips.reduce((s, t) => s + (t.distanceTravelledKm ?? 0), 0).toFixed(2),
              ),
            },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.FUEL_EXPENSES: {
          const entries = await tx.fuelRecord.findMany({
            where: {
              organizationId: auth.organizationId,
              recordedAt: { gte: fromDate, lte: toDate },
              ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
            },
            include: { vehicle: { select: { registrationNumber: true } } },
            orderBy: { recordedAt: 'desc' },
            take: maxRows,
          });

          const rows: ReportRow[] = entries.map((e) => ({
            recordedAt: e.recordedAt.toISOString(),
            vehicleRegistration: e.vehicle.registrationNumber,
            liters: e.liters,
            costAmount: e.costAmount,
            currency: e.currency,
            odometerKm: e.odometerKm,
            dataSource: e.dataSource,
            isEstimated: e.isEstimated,
          }));

          return {
            reportType,
            title: 'Fuel Expenditure Report',
            generatedAt,
            dateRange,
            columns: [
              'recordedAt',
              'vehicleRegistration',
              'liters',
              'costAmount',
              'currency',
              'odometerKm',
              'dataSource',
              'isEstimated',
            ],
            rows,
            summary: {
              totalLiters: Number(entries.reduce((s, e) => s + e.liters, 0).toFixed(2)),
              totalCost: Number(entries.reduce((s, e) => s + e.costAmount, 0).toFixed(2)),
            },
            containsSimulatedData: false,
            containsEstimatedData: entries.some((e) => e.isEstimated),
          };
        }

        case ReportType.MAINTENANCE_EXPENSES: {
          const records = await tx.maintenanceRecord.findMany({
            where: {
              organizationId: auth.organizationId,
              servicedAt: { gte: fromDate, lte: toDate },
              ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
            },
            include: { vehicle: { select: { registrationNumber: true } } },
            orderBy: { servicedAt: 'desc' },
            take: maxRows,
          });

          const rows: ReportRow[] = records.map((r) => ({
            servicedAt: r.servicedAt.toISOString(),
            vehicleRegistration: r.vehicle.registrationNumber,
            type: r.type,
            status: r.status,
            partsCost: r.partsCost,
            laborCost: r.laborCost,
            totalCost: r.totalCost,
            downtimeHours: r.downtimeHours,
          }));

          return {
            reportType,
            title: 'Maintenance Expenditure & Downtime Report',
            generatedAt,
            dateRange,
            columns: [
              'servicedAt',
              'vehicleRegistration',
              'type',
              'status',
              'partsCost',
              'laborCost',
              'totalCost',
              'downtimeHours',
            ],
            rows,
            summary: {
              totalCost: Number(records.reduce((s, r) => s + r.totalCost, 0).toFixed(2)),
              totalDowntimeHours: Number(
                records.reduce((s, r) => s + r.downtimeHours, 0).toFixed(2),
              ),
            },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.DRIVER_ACTIVITY: {
          const drivers = await tx.driver.findMany({
            where: { organizationId: auth.organizationId, archivedAt: null },
            include: {
              trips: {
                where: { plannedDeparture: { gte: fromDate, lte: toDate } },
                select: { status: true, distanceTravelledKm: true },
              },
            },
            take: maxRows,
          });

          const rows: ReportRow[] = drivers.map((d) => ({
            employeeId: d.employeeId,
            fullName: d.fullName,
            employmentStatus: d.employmentStatus,
            availabilityStatus: d.availabilityStatus,
            tripCount: d.trips.length,
            distanceTravelledKm: Number(
              d.trips.reduce((s, t) => s + (t.distanceTravelledKm ?? 0), 0).toFixed(2),
            ),
          }));

          return {
            reportType,
            title: 'Driver Activity Report',
            generatedAt,
            dateRange,
            columns: [
              'employeeId',
              'fullName',
              'employmentStatus',
              'availabilityStatus',
              'tripCount',
              'distanceTravelledKm',
            ],
            rows,
            summary: { driverCount: rows.length },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.GEOFENCE_EVENTS: {
          const events = await tx.geofenceEvent.findMany({
            where: {
              organizationId: auth.organizationId,
              occurredAt: { gte: fromDate, lte: toDate },
              ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
            },
            include: {
              geofence: { select: { name: true, zoneType: true } },
              vehicle: { select: { registrationNumber: true } },
            },
            orderBy: { occurredAt: 'desc' },
            take: maxRows,
          });

          const rows: ReportRow[] = events.map((ev) => ({
            occurredAt: ev.occurredAt.toISOString(),
            geofenceName: ev.geofence.name,
            zoneType: ev.geofence.zoneType,
            vehicleRegistration: ev.vehicle.registrationNumber,
            eventType: ev.eventType,
          }));

          return {
            reportType,
            title: 'Geofence Events Report',
            generatedAt,
            dateRange,
            columns: ['occurredAt', 'geofenceName', 'zoneType', 'vehicleRegistration', 'eventType'],
            rows,
            summary: { eventCount: rows.length },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.COST_PER_KM: {
          const vehicles = await tx.vehicle.findMany({
            where: {
              organizationId: auth.organizationId,
              status: { not: VehicleStatus.ARCHIVED },
              ...(filters.vehicleId ? { id: filters.vehicleId } : {}),
            },
            include: {
              trips: {
                where: { plannedDeparture: { gte: fromDate, lte: toDate } },
                select: { distanceTravelledKm: true },
              },
              fuelRecords: {
                where: { recordedAt: { gte: fromDate, lte: toDate } },
                select: { costAmount: true, isEstimated: true },
              },
              maintenanceRecords: {
                where: { servicedAt: { gte: fromDate, lte: toDate } },
                select: { totalCost: true },
              },
            },
            take: maxRows,
          });

          const rows: ReportRow[] = vehicles.map((v) => {
            const distanceKm = Number(
              v.trips.reduce((sum, t) => sum + (t.distanceTravelledKm ?? 0), 0).toFixed(2),
            );
            const fuelCost = Number(v.fuelRecords.reduce((sum, f) => sum + f.costAmount, 0).toFixed(2));
            const maintCost = Number(v.maintenanceRecords.reduce((sum, m) => sum + m.totalCost, 0).toFixed(2));
            const totalCost = Number((fuelCost + maintCost).toFixed(2));
            return {
              registrationNumber: v.registrationNumber,
              vehicleName: v.name,
              distanceKm,
              fuelCost,
              maintenanceCost: maintCost,
              totalCost,
              costPerKm: distanceKm > 0 ? Number((totalCost / distanceKm).toFixed(2)) : null,
            };
          });

          return {
            reportType,
            title: 'Cost per Kilometre Report',
            generatedAt,
            dateRange,
            columns: [
              'registrationNumber',
              'vehicleName',
              'distanceKm',
              'fuelCost',
              'maintenanceCost',
              'totalCost',
              'costPerKm',
            ],
            rows,
            summary: {
              vehicleCount: rows.length,
              totalCost: Number(rows.reduce((s, r) => s + Number(r['totalCost'] ?? 0), 0).toFixed(2)),
              totalDistanceKm: Number(rows.reduce((s, r) => s + Number(r['distanceKm'] ?? 0), 0).toFixed(2)),
            },
            containsSimulatedData: false,
            containsEstimatedData: vehicles.some((v) => v.fuelRecords.some((f) => f.isEstimated)),
          };
        }

        case ReportType.DRIVER_SAFETY: {
          const drivers = await tx.driver.findMany({
            where: { organizationId: auth.organizationId, archivedAt: null },
            include: {
              alerts: {
                where: { triggeredAt: { gte: fromDate, lte: toDate } },
                select: { type: true, priority: true },
              },
              trips: {
                where: { plannedDeparture: { gte: fromDate, lte: toDate } },
                select: { distanceTravelledKm: true },
              },
            },
            take: maxRows,
          });

          const rows: ReportRow[] = drivers.map((d) => {
            const speedingAlerts = d.alerts.filter((a) => a.type === AlertType.SPEED_THRESHOLD).length;
            const geofenceBreaches = d.alerts.filter(
              (a) => a.type === AlertType.GEOFENCE_ENTER || a.type === AlertType.GEOFENCE_EXIT,
            ).length;
            return {
              employeeId: d.employeeId,
              fullName: d.fullName,
              tripCount: d.trips.length,
              distanceKm: Number(d.trips.reduce((s, t) => s + (t.distanceTravelledKm ?? 0), 0).toFixed(2)),
              speedingAlerts,
              geofenceBreaches,
              totalAlerts: d.alerts.length,
            };
          });

          return {
            reportType,
            title: 'Driver Safety & Speeding Summary Report',
            generatedAt,
            dateRange,
            columns: [
              'employeeId',
              'fullName',
              'tripCount',
              'distanceKm',
              'speedingAlerts',
              'geofenceBreaches',
              'totalAlerts',
            ],
            rows,
            summary: {
              driverCount: rows.length,
              totalSpeedingAlerts: rows.reduce((s, r) => s + Number(r['speedingAlerts'] ?? 0), 0),
            },
            containsSimulatedData: false,
            containsEstimatedData: false,
          };
        }

        case ReportType.GPS_AVAILABILITY: {
          const now = new Date();
          const devices = await tx.gpsDevice.findMany({
            where: {
              organizationId: auth.organizationId,
              ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
            },
            include: { vehicle: { select: { registrationNumber: true } } },
            take: maxRows,
          });

          const rows: ReportRow[] = devices.map((d) => ({
            deviceIdentifier: d.deviceIdentifier,
            vehicleRegistration: d.vehicle?.registrationNumber ?? 'Unpaired',
            connectionStatus: computeDeviceConnectionStatus(d.lastTelemetryAt, now),
            lastTelemetryAt: d.lastTelemetryAt?.toISOString() ?? null,
            isSimulated: d.isSimulated,
          }));

          return {
            reportType,
            title: 'GPS Device Availability Report',
            generatedAt,
            dateRange,
            columns: [
              'deviceIdentifier',
              'vehicleRegistration',
              'connectionStatus',
              'lastTelemetryAt',
              'isSimulated',
            ],
            rows,
            summary: { deviceCount: rows.length },
            containsSimulatedData: devices.some((d) => d.isSimulated),
            containsEstimatedData: false,
          };
        }

        default:
          throw new BadRequestException(`Unsupported report type: ${String(reportType)}`);
      }
    });
  }

  async exportCsv(
    auth: AuthContext,
    reportType: ReportType,
    filters: ReportFilterOptions,
  ): Promise<string> {
    const report = await this.generateReport(auth, reportType, filters);
    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'REPORT_EXPORTED_CSV',
      resourceType: 'Report',
      resourceId: reportType,
      metadata: { rowCount: report.rows.length },
    });
    return formatReportAsCsv(report);
  }

  async exportPdf(
    auth: AuthContext,
    reportType: ReportType,
    filters: ReportFilterOptions,
  ): Promise<Buffer> {
    const report = await this.generateReport(auth, reportType, filters);
    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'REPORT_EXPORTED_PDF',
      resourceType: 'Report',
      resourceId: reportType,
      metadata: { rowCount: report.rows.length },
    });
    return renderReportAsPdf(report);
  }

  async streamCsv(
    auth: AuthContext,
    reportType: ReportType,
    filters: ReportFilterOptions,
  ): Promise<Readable> {
    const report = await this.generateReport(auth, reportType, filters);
    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'REPORT_STREAMED_CSV',
      resourceType: 'Report',
      resourceId: reportType,
      metadata: { rowCount: report.rows.length },
    });
    return createCsvReportStream(report);
  }
}
