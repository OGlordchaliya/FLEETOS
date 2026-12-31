import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  FuelDataSource as PrismaFuelDataSource,
  FuelType as PrismaFuelType,
  ImportEntityType as PrismaImportEntityType,
  ImportJobStatus as PrismaImportJobStatus,
  ImportSourceFormat as PrismaImportSourceFormat,
  Prisma,
} from '@prisma/client';
import {
  AuthContext,
  FuelDataSource,
  FuelType,
  ImportEntitySpec,
  ImportEntityType,
  ImportJobStatus,
  ImportJobSummary,
  ImportJobView,
  ImportPreviewRow,
  ImportRowIssue,
  ImportSourceFormat,
  PermissionCode,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
import { ExecuteImportDto, PreviewImportDto } from './dto/import.dto';
import {
  MAX_IMPORT_BYTES,
  normalizeHeaderKey,
  parseCsvBuffer,
  parseFlexibleDateValue,
  parseXlsxBuffer,
  sanitizeSpreadsheetCell,
} from './tabular-parser';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FUEL_TYPES = new Set<string>(Object.values(FuelType));
const FUEL_SOURCES = new Set<string>(Object.values(FuelDataSource));
const MAX_STORED_ERRORS = 500;

export const IMPORT_ENTITY_SPECS: readonly ImportEntitySpec[] = [
  {
    entityType: ImportEntityType.VEHICLES,
    label: 'Vehicles Fleet Roster',
    description: 'Import trucks, vans, or trailers cleanly into your tenant fleet.',
    templateFilename: 'fleetos-vehicles-template.csv',
    sampleCsvHeader:
      'registrationNumber,name,vehicleType,manufacturer,model,year,fuelType,odometerKm,insurancePolicyNo,insuranceExpiry',
    fields: [
      {
        key: 'registrationNumber',
        label: 'Registration Number',
        required: true,
        description: 'Unique plate / registration ID within your organization.',
        aliases: ['registrationnumber', 'regno', 'plate', 'platenumber', 'vehicleplate'],
      },
      {
        key: 'name',
        label: 'Vehicle Name',
        required: true,
        description: 'Operational display name (e.g., Convoy Hauler 01).',
        aliases: ['name', 'vehiclename', 'unitname', 'label'],
      },
      {
        key: 'vehicleType',
        label: 'Vehicle Type',
        required: true,
        description: 'e.g., Heavy Truck, Van, Tanker, Box Truck.',
        aliases: ['vehicletype', 'type', 'category'],
      },
      {
        key: 'manufacturer',
        label: 'Manufacturer',
        required: true,
        description: 'OEM make (e.g., Tata Motors, Volvo, Freightliner).',
        aliases: ['manufacturer', 'make', 'oem', 'brand'],
      },
      {
        key: 'model',
        label: 'Model',
        required: true,
        description: 'Vehicle model name/series.',
        aliases: ['model', 'vehiclemodel'],
      },
      {
        key: 'year',
        label: 'Model Year',
        required: true,
        description: 'Integer year between 1950 and 2100.',
        aliases: ['year', 'modelyear'],
      },
      {
        key: 'fuelType',
        label: 'Fuel Type',
        required: false,
        description: 'DIESEL, PETROL, ELECTRIC, HYBRID, CNG, LPG (defaults to DIESEL).',
        aliases: ['fueltype', 'fuel'],
      },
      {
        key: 'odometerKm',
        label: 'Odometer (km)',
        required: false,
        description: 'Non-negative starting odometer reading.',
        aliases: ['odometerkm', 'odometer', 'mileage', 'currentodometer'],
      },
      {
        key: 'insurancePolicyNo',
        label: 'Insurance Policy No',
        required: false,
        description: 'Optional policy identifier.',
        aliases: ['insurancepolicyno', 'policyno', 'insurancepolicy'],
      },
      {
        key: 'insuranceExpiry',
        label: 'Insurance Expiry',
        required: false,
        description: 'Optional ISO date (YYYY-MM-DD) or Excel serial date.',
        aliases: ['insuranceexpiry', 'insuranceexpiresat'],
      },
    ],
  },
  {
    entityType: ImportEntityType.DRIVERS,
    label: 'Drivers Roster',
    description: 'Import driver employee IDs, names, contacts, and licence expiry dates.',
    templateFilename: 'fleetos-drivers-template.csv',
    sampleCsvHeader:
      'employeeId,fullName,licenceNumber,phone,email,licenceCategory,licenceExpiry,emergencyContact',
    fields: [
      {
        key: 'employeeId',
        label: 'Employee ID',
        required: true,
        description: 'Unique staff/driver employee identifier in your organization.',
        aliases: ['employeeid', 'empid', 'driverid', 'staffid'],
      },
      {
        key: 'fullName',
        label: 'Full Name',
        required: true,
        description: 'Driver full legal name.',
        aliases: ['fullname', 'name', 'drivername'],
      },
      {
        key: 'licenceNumber',
        label: 'Licence Number',
        required: true,
        description: 'Commercial driving licence number.',
        aliases: ['licencenumber', 'licensenumber', 'licence', 'license', 'dlnumber'],
      },
      {
        key: 'phone',
        label: 'Phone',
        required: false,
        description: 'Driver mobile number.',
        aliases: ['phone', 'phonenumber', 'mobile'],
      },
      {
        key: 'email',
        label: 'Email',
        required: false,
        description: 'Driver work email.',
        aliases: ['email', 'emailaddress'],
      },
      {
        key: 'licenceCategory',
        label: 'Licence Category',
        required: false,
        description: 'e.g., HGV, LMV, Commercial.',
        aliases: ['licencecategory', 'licensecategory', 'licenceclass'],
      },
      {
        key: 'licenceExpiry',
        label: 'Licence Expiry',
        required: false,
        description: 'Optional ISO date (YYYY-MM-DD) or Excel serial date.',
        aliases: ['licenceexpiry', 'licenseexpiry', 'dlexpiry'],
      },
      {
        key: 'emergencyContact',
        label: 'Emergency Contact',
        required: false,
        description: 'Optional emergency contact details.',
        aliases: ['emergencycontact', 'emergencyphone'],
      },
    ],
  },
  {
    entityType: ImportEntityType.FUEL_RECORDS,
    label: 'Historical Fuel Logs',
    description: 'Import verified historical fuel receipts linked to existing fleet vehicles.',
    templateFilename: 'fleetos-fuel-template.csv',
    sampleCsvHeader:
      'vehicleRegistration,recordedAt,liters,costAmount,currency,odometerKm,stationName,driverEmployeeId,dataSource',
    fields: [
      {
        key: 'vehicleRegistration',
        label: 'Vehicle Registration',
        required: true,
        description: 'Must match an active vehicle registration number in this organization.',
        aliases: ['vehicleregistration', 'registrationnumber', 'regno', 'plate'],
      },
      {
        key: 'liters',
        label: 'Liters',
        required: true,
        description: 'Positive fuel volume (> 0).',
        aliases: ['liters', 'litres', 'volume', 'quantity'],
      },
      {
        key: 'costAmount',
        label: 'Cost Amount',
        required: true,
        description: 'Non-negative transaction amount.',
        aliases: ['costamount', 'cost', 'amount', 'totalcost'],
      },
      {
        key: 'odometerKm',
        label: 'Odometer (km)',
        required: true,
        description: 'Non-negative odometer reading at refuel.',
        aliases: ['odometerkm', 'odometer', 'mileage'],
      },
      {
        key: 'recordedAt',
        label: 'Recorded At',
        required: false,
        description: 'ISO timestamp/date or Excel date (defaults to import time if omitted).',
        aliases: ['recordedat', 'date', 'fueldate', 'timestamp'],
      },
      {
        key: 'currency',
        label: 'Currency',
        required: false,
        description: '3-letter currency code (defaults to USD).',
        aliases: ['currency'],
      },
      {
        key: 'stationName',
        label: 'Station Name',
        required: false,
        description: 'Fuel station label.',
        aliases: ['stationname', 'station', 'vendor'],
      },
      {
        key: 'driverEmployeeId',
        label: 'Driver Employee ID',
        required: false,
        description: 'Optional employee ID matching an active driver.',
        aliases: ['driveremployeeid', 'employeeid', 'driverid'],
      },
      {
        key: 'dataSource',
        label: 'Data Source',
        required: false,
        description: 'MANUAL_ENTRY or FUEL_CARD (defaults to MANUAL_ENTRY).',
        aliases: ['datasource', 'source'],
      },
    ],
  },
  {
    entityType: ImportEntityType.ROUTES,
    label: 'Routes & Corridors',
    description: 'Import planned route templates with origin, destination, distance, and duration.',
    templateFilename: 'fleetos-routes-template.csv',
    sampleCsvHeader: 'name,originLabel,destinationLabel,plannedDistanceKm,estimatedDurationMin',
    fields: [
      {
        key: 'name',
        label: 'Route Name',
        required: true,
        description: 'Unique route template name.',
        aliases: ['name', 'routename', 'corridor'],
      },
      {
        key: 'originLabel',
        label: 'Origin Label',
        required: true,
        description: 'Start hub or location label.',
        aliases: ['originlabel', 'origin', 'start', 'from'],
      },
      {
        key: 'destinationLabel',
        label: 'Destination Label',
        required: true,
        description: 'End hub or delivery location label.',
        aliases: ['destinationlabel', 'destination', 'end', 'to'],
      },
      {
        key: 'plannedDistanceKm',
        label: 'Planned Distance (km)',
        required: false,
        description: 'Non-negative distance in km.',
        aliases: ['planneddistancekm', 'distancekm', 'distance'],
      },
      {
        key: 'estimatedDurationMin',
        label: 'Estimated Duration (min)',
        required: false,
        description: 'Positive integer minutes.',
        aliases: ['estimateddurationmin', 'durationmin', 'duration'],
      },
    ],
  },
];

@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
  ) {}

  getSpecs(): readonly ImportEntitySpec[] {
    return IMPORT_ENTITY_SPECS;
  }

  private assertWritePermission(auth: AuthContext, entityType: ImportEntityType): void {
    const required =
      entityType === ImportEntityType.VEHICLES
        ? PermissionCode.VEHICLES_WRITE
        : entityType === ImportEntityType.DRIVERS
          ? PermissionCode.DRIVERS_WRITE
          : entityType === ImportEntityType.FUEL_RECORDS
            ? PermissionCode.FUEL_WRITE
            : PermissionCode.TRIPS_WRITE;

    if (!auth.permissions.includes(required)) {
      throw new ForbiddenException(
        `Permission ${required} is required to import ${entityType} records.`,
      );
    }
  }

  private resolveColumnMapping(
    spec: ImportEntitySpec,
    headers: string[],
    provided?: Record<string, string>,
  ): Record<string, string> {
    const headerByExact = new Set(headers);
    const headerByNormalized = new Map<string, string>();
    for (const h of headers) {
      headerByNormalized.set(normalizeHeaderKey(h), h);
    }

    const mapping: Record<string, string> = {};
    const validFieldKeys = new Set(spec.fields.map((f) => f.key));

    if (provided) {
      for (const [targetKey, sourceCol] of Object.entries(provided)) {
        if (!validFieldKeys.has(targetKey)) {
          throw new BadRequestException(`Unknown target import field "${targetKey}".`);
        }
        if (typeof sourceCol === 'string' && sourceCol.trim().length > 0) {
          const trimmedCol = sourceCol.trim();
          if (!headerByExact.has(trimmedCol)) {
            throw new BadRequestException(
              `Mapped source column "${trimmedCol}" for "${targetKey}" was not found in file headers.`,
            );
          }
          mapping[targetKey] = trimmedCol;
        }
      }
    }

    for (const field of spec.fields) {
      if (mapping[field.key]) continue;
      for (const alias of field.aliases) {
        const matched = headerByNormalized.get(alias);
        if (matched) {
          mapping[field.key] = matched;
          break;
        }
      }
    }

    return mapping;
  }

  async previewImport(auth: AuthContext, dto: PreviewImportDto): Promise<ImportJobView> {
    this.assertWritePermission(auth, dto.entityType);

    const spec = IMPORT_ENTITY_SPECS.find((s) => s.entityType === dto.entityType);
    if (!spec) {
      throw new BadRequestException(`Unsupported import entity type: ${String(dto.entityType)}`);
    }

    const buffer = Buffer.from(dto.contentBase64.replace(/\s+/g, ''), 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMPORT_BYTES) {
      throw new BadRequestException(
        `Decoded import file must be between 1 byte and ${MAX_IMPORT_BYTES} bytes.`,
      );
    }

    const fileSha256 = createHash('sha256').update(buffer).digest('hex');
    const parsed =
      dto.sourceFormat === ImportSourceFormat.XLSX
        ? parseXlsxBuffer(buffer)
        : parseCsvBuffer(buffer);
    const columnMapping = this.resolveColumnMapping(spec, parsed.headers, dto.columnMapping);

    const jobView = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const validation = await this.validateAndClassifyRows(
        tx,
        auth.organizationId,
        dto.entityType,
        parsed.rows,
        columnMapping,
      );

      const summary: ImportJobSummary = {
        totalRows: validation.previewRows.length,
        validRows: validation.previewRows.filter((r) => r.status === 'VALID').length,
        duplicateRows: validation.previewRows.filter((r) => r.status === 'DUPLICATE').length,
        errorRows: validation.previewRows.filter((r) => r.status === 'ERROR').length,
        importedRows: 0,
        skippedDuplicateRows: 0,
      };

      const job = await tx.dataImportJob.create({
        data: {
          organizationId: auth.organizationId,
          createdById: auth.userId,
          entityType: dto.entityType as unknown as PrismaImportEntityType,
          sourceFormat: dto.sourceFormat as unknown as PrismaImportSourceFormat,
          fileName: dto.fileName.trim().slice(0, 255),
          fileSha256,
          status: PrismaImportJobStatus.PREVIEWED,
          detectedHeadersJson: parsed.headers as unknown as Prisma.InputJsonValue,
          columnMappingJson: columnMapping as unknown as Prisma.InputJsonValue,
          summaryJson: summary as unknown as Prisma.InputJsonValue,
          errorsJson: validation.issues.slice(0, MAX_STORED_ERRORS) as unknown as Prisma.InputJsonValue,
          normalizedRowsJson: validation.previewRows as unknown as Prisma.InputJsonValue,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DATA_IMPORT_PREVIEWED',
          resourceType: 'DataImportJob',
          resourceId: job.id,
          metadata: {
            entityType: dto.entityType,
            sourceFormat: dto.sourceFormat,
            totalRows: summary.totalRows,
            validRows: summary.validRows,
            duplicateRows: summary.duplicateRows,
            errorRows: summary.errorRows,
          },
        },
        tx,
      );

      return this.toJobView(job, validation.previewRows.slice(0, 100));
    });

    return jobView;
  }

  private async validateAndClassifyRows(
    tx: Prisma.TransactionClient,
    organizationId: string,
    entityType: ImportEntityType,
    rows: Array<Record<string, string>>,
    mapping: Record<string, string>,
  ): Promise<{ previewRows: ImportPreviewRow[]; issues: ImportRowIssue[] }> {
    const issues: ImportRowIssue[] = [];
    const previewRows: ImportPreviewRow[] = [];

    const existingRegs = new Set<string>();
    const vehicleByReg = new Map<string, string>();
    const existingEmpIds = new Set<string>();
    const driverByEmpId = new Map<string, string>();
    const existingRouteNames = new Set<string>();
    const existingFuelKeys = new Set<string>();

    if (entityType === ImportEntityType.VEHICLES) {
      const vehicles = await tx.vehicle.findMany({
        where: { organizationId },
        select: { registrationNumber: true },
      });
      for (const v of vehicles) {
        existingRegs.add(v.registrationNumber.trim().toUpperCase());
      }
    } else if (entityType === ImportEntityType.DRIVERS) {
      const drivers = await tx.driver.findMany({
        where: { organizationId },
        select: { employeeId: true },
      });
      for (const d of drivers) {
        existingEmpIds.add(d.employeeId.trim().toUpperCase());
      }
    } else if (entityType === ImportEntityType.FUEL_RECORDS) {
      const [vehicles, drivers, existingFuel] = await Promise.all([
        tx.vehicle.findMany({
          where: { organizationId, archivedAt: null },
          select: { id: true, registrationNumber: true },
        }),
        tx.driver.findMany({
          where: { organizationId, archivedAt: null },
          select: { id: true, employeeId: true },
        }),
        tx.fuelRecord.findMany({
          where: { organizationId },
          select: { vehicleId: true, recordedAt: true, odometerKm: true, liters: true },
          take: 5000,
        }),
      ]);
      for (const v of vehicles) {
        vehicleByReg.set(v.registrationNumber.trim().toUpperCase(), v.id);
      }
      for (const d of drivers) {
        driverByEmpId.set(d.employeeId.trim().toUpperCase(), d.id);
      }
      for (const f of existingFuel) {
        existingFuelKeys.add(
          `${f.vehicleId}|${f.recordedAt.toISOString().slice(0, 16)}|${f.odometerKm}|${f.liters}`,
        );
      }
    } else if (entityType === ImportEntityType.ROUTES) {
      const routes = await tx.route.findMany({
        where: { organizationId },
        select: { name: true },
      });
      for (const r of routes) {
        existingRouteNames.add(r.name.trim().toLowerCase());
      }
    }

    const seenKeysInFile = new Set<string>();
    const cellOf = (row: Record<string, string>, fieldKey: string): string => {
      const sourceCol = mapping[fieldKey];
      return sourceCol ? (row[sourceCol] ?? '').trim() : '';
    };

    for (let idx = 0; idx < rows.length; idx += 1) {
      const row = rows[idx]!;
      const rowNumber = idx + 2; // 1-indexed spreadsheet row (row 1 is headers)
      const rowIssues: ImportRowIssue[] = [];
      const normalized: Record<string, string | number | boolean | null> = {};

      if (entityType === ImportEntityType.VEHICLES) {
        const reg = cellOf(row, 'registrationNumber').toUpperCase();
        const name = cellOf(row, 'name');
        const vehicleType = cellOf(row, 'vehicleType');
        const manufacturer = cellOf(row, 'manufacturer');
        const model = cellOf(row, 'model');
        const rawYear = cellOf(row, 'year');
        const rawFuelType = cellOf(row, 'fuelType').toUpperCase() || FuelType.DIESEL;
        const rawOdo = cellOf(row, 'odometerKm') || '0';
        const insurancePolicyNo = cellOf(row, 'insurancePolicyNo') || null;
        const rawInsuranceExpiry = cellOf(row, 'insuranceExpiry');

        if (reg.length < 2 || reg.length > 40) {
          rowIssues.push({ rowNumber, field: 'registrationNumber', severity: 'ERROR', message: 'Registration number must be 2–40 chars.' });
        }
        if (name.length < 2 || name.length > 120) {
          rowIssues.push({ rowNumber, field: 'name', severity: 'ERROR', message: 'Vehicle name must be 2–120 chars.' });
        }
        if (vehicleType.length < 2 || vehicleType.length > 60) {
          rowIssues.push({ rowNumber, field: 'vehicleType', severity: 'ERROR', message: 'Vehicle type must be 2–60 chars.' });
        }
        if (manufacturer.length < 1 || manufacturer.length > 80) {
          rowIssues.push({ rowNumber, field: 'manufacturer', severity: 'ERROR', message: 'Manufacturer is required (max 80 chars).' });
        }
        if (model.length < 1 || model.length > 80) {
          rowIssues.push({ rowNumber, field: 'model', severity: 'ERROR', message: 'Model is required (max 80 chars).' });
        }

        const year = Number.parseInt(rawYear, 10);
        if (!/^\d{4}$/.test(rawYear) || year < 1950 || year > 2100) {
          rowIssues.push({ rowNumber, field: 'year', severity: 'ERROR', message: 'Year must be a 4-digit integer (1950–2100).' });
        }
        if (!FUEL_TYPES.has(rawFuelType)) {
          rowIssues.push({ rowNumber, field: 'fuelType', severity: 'ERROR', message: `Unsupported fuelType "${rawFuelType}".` });
        }
        const odometerKm = Number(rawOdo);
        if (!Number.isFinite(odometerKm) || odometerKm < 0) {
          rowIssues.push({ rowNumber, field: 'odometerKm', severity: 'ERROR', message: 'Odometer must be >= 0.' });
        }

        let insuranceExpiryIso: string | null = null;
        if (rawInsuranceExpiry) {
          const parsedDate = parseFlexibleDateValue(rawInsuranceExpiry);
          if (!parsedDate) {
            rowIssues.push({ rowNumber, field: 'insuranceExpiry', severity: 'ERROR', message: `Invalid insuranceExpiry date "${rawInsuranceExpiry}".` });
          } else {
            insuranceExpiryIso = parsedDate.toISOString();
          }
        }

        Object.assign(normalized, {
          registrationNumber: reg,
          name,
          vehicleType,
          manufacturer,
          model,
          year,
          fuelType: rawFuelType,
          odometerKm,
          insurancePolicyNo,
          insuranceExpiry: insuranceExpiryIso,
        });

        if (rowIssues.length === 0) {
          if (seenKeysInFile.has(reg)) {
            rowIssues.push({ rowNumber, field: 'registrationNumber', severity: 'DUPLICATE', message: `Duplicate registration "${reg}" inside import file.` });
          } else if (existingRegs.has(reg)) {
            rowIssues.push({ rowNumber, field: 'registrationNumber', severity: 'DUPLICATE', message: `Vehicle registration "${reg}" already exists in organization.` });
          } else {
            seenKeysInFile.add(reg);
          }
        }
      } else if (entityType === ImportEntityType.DRIVERS) {
        const employeeId = cellOf(row, 'employeeId').toUpperCase();
        const fullName = cellOf(row, 'fullName');
        const licenceNumber = cellOf(row, 'licenceNumber');
        const phone = cellOf(row, 'phone') || null;
        const rawEmail = cellOf(row, 'email');
        const email = rawEmail ? rawEmail.toLowerCase() : null;
        const licenceCategory = cellOf(row, 'licenceCategory') || null;
        const rawLicenceExpiry = cellOf(row, 'licenceExpiry');
        const emergencyContact = cellOf(row, 'emergencyContact') || null;

        if (employeeId.length < 2 || employeeId.length > 60) {
          rowIssues.push({ rowNumber, field: 'employeeId', severity: 'ERROR', message: 'employeeId must be 2–60 chars.' });
        }
        if (fullName.length < 2 || fullName.length > 160) {
          rowIssues.push({ rowNumber, field: 'fullName', severity: 'ERROR', message: 'fullName must be 2–160 chars.' });
        }
        if (licenceNumber.length < 4 || licenceNumber.length > 80) {
          rowIssues.push({ rowNumber, field: 'licenceNumber', severity: 'ERROR', message: 'licenceNumber must be 4–80 chars.' });
        }
        if (email && !EMAIL_REGEX.test(email)) {
          rowIssues.push({ rowNumber, field: 'email', severity: 'ERROR', message: `Invalid email "${email}".` });
        }

        let licenceExpiryIso: string | null = null;
        if (rawLicenceExpiry) {
          const parsedDate = parseFlexibleDateValue(rawLicenceExpiry);
          if (!parsedDate) {
            rowIssues.push({ rowNumber, field: 'licenceExpiry', severity: 'ERROR', message: `Invalid licenceExpiry "${rawLicenceExpiry}".` });
          } else {
            licenceExpiryIso = parsedDate.toISOString();
          }
        }

        Object.assign(normalized, {
          employeeId,
          fullName,
          licenceNumber,
          phone,
          email,
          licenceCategory,
          licenceExpiry: licenceExpiryIso,
          emergencyContact,
        });

        if (rowIssues.length === 0) {
          if (seenKeysInFile.has(employeeId)) {
            rowIssues.push({ rowNumber, field: 'employeeId', severity: 'DUPLICATE', message: `Duplicate employeeId "${employeeId}" inside import file.` });
          } else if (existingEmpIds.has(employeeId)) {
            rowIssues.push({ rowNumber, field: 'employeeId', severity: 'DUPLICATE', message: `Driver employeeId "${employeeId}" already exists in organization.` });
          } else {
            seenKeysInFile.add(employeeId);
          }
        }
      } else if (entityType === ImportEntityType.FUEL_RECORDS) {
        const reg = cellOf(row, 'vehicleRegistration').toUpperCase();
        const vehicleId = vehicleByReg.get(reg) ?? null;
        const liters = Number(cellOf(row, 'liters'));
        const costAmount = Number(cellOf(row, 'costAmount'));
        const odometerKm = Number(cellOf(row, 'odometerKm'));
        const rawRecordedAt = cellOf(row, 'recordedAt');
        const currency = (cellOf(row, 'currency') || 'USD').toUpperCase();
        const stationName = cellOf(row, 'stationName') || null;
        const empId = cellOf(row, 'driverEmployeeId').toUpperCase();
        const driverId = empId ? (driverByEmpId.get(empId) ?? null) : null;
        const dataSource = (cellOf(row, 'dataSource').toUpperCase() || FuelDataSource.MANUAL_ENTRY);

        if (!vehicleId) {
          rowIssues.push({ rowNumber, field: 'vehicleRegistration', severity: 'ERROR', message: `Active vehicle "${reg || '(blank)'}" not found in organization.` });
        }
        if (empId && !driverId) {
          rowIssues.push({ rowNumber, field: 'driverEmployeeId', severity: 'ERROR', message: `Active driver "${empId}" not found in organization.` });
        }
        if (!Number.isFinite(liters) || liters <= 0) {
          rowIssues.push({ rowNumber, field: 'liters', severity: 'ERROR', message: 'Liters must be > 0.' });
        }
        if (!Number.isFinite(costAmount) || costAmount < 0) {
          rowIssues.push({ rowNumber, field: 'costAmount', severity: 'ERROR', message: 'Cost amount must be >= 0.' });
        }
        if (!Number.isFinite(odometerKm) || odometerKm < 0) {
          rowIssues.push({ rowNumber, field: 'odometerKm', severity: 'ERROR', message: 'Odometer must be >= 0.' });
        }
        if (!/^[A-Z]{3}$/.test(currency)) {
          rowIssues.push({ rowNumber, field: 'currency', severity: 'ERROR', message: 'Currency must be a 3-letter ISO code.' });
        }
        if (!FUEL_SOURCES.has(dataSource)) {
          rowIssues.push({ rowNumber, field: 'dataSource', severity: 'ERROR', message: `Unsupported dataSource "${dataSource}".` });
        }

        let recordedAtDate = new Date();
        if (rawRecordedAt) {
          const parsedDate = parseFlexibleDateValue(rawRecordedAt);
          if (!parsedDate) {
            rowIssues.push({ rowNumber, field: 'recordedAt', severity: 'ERROR', message: `Invalid recordedAt "${rawRecordedAt}".` });
          } else {
            recordedAtDate = parsedDate;
          }
        }

        Object.assign(normalized, {
          vehicleRegistration: reg,
          vehicleId,
          driverId,
          liters,
          costAmount,
          odometerKm,
          currency,
          stationName,
          dataSource,
          recordedAt: recordedAtDate.toISOString(),
        });

        if (rowIssues.length === 0 && vehicleId) {
          const dedupKey = `${vehicleId}|${recordedAtDate.toISOString().slice(0, 16)}|${odometerKm}|${liters}`;
          if (seenKeysInFile.has(dedupKey) || existingFuelKeys.has(dedupKey)) {
            rowIssues.push({ rowNumber, field: 'vehicleRegistration', severity: 'DUPLICATE', message: `Duplicate fuel transaction (${reg}, ${odometerKm} km, ${liters} L).` });
          } else {
            seenKeysInFile.add(dedupKey);
          }
        }
      } else {
        const name = cellOf(row, 'name');
        const originLabel = cellOf(row, 'originLabel');
        const destinationLabel = cellOf(row, 'destinationLabel');
        const rawDist = cellOf(row, 'plannedDistanceKm');
        const rawDur = cellOf(row, 'estimatedDurationMin');

        if (name.length < 2 || name.length > 160) {
          rowIssues.push({ rowNumber, field: 'name', severity: 'ERROR', message: 'Route name must be 2–160 chars.' });
        }
        if (originLabel.length < 2 || originLabel.length > 200) {
          rowIssues.push({ rowNumber, field: 'originLabel', severity: 'ERROR', message: 'Origin label must be 2–200 chars.' });
        }
        if (destinationLabel.length < 2 || destinationLabel.length > 200) {
          rowIssues.push({ rowNumber, field: 'destinationLabel', severity: 'ERROR', message: 'Destination label must be 2–200 chars.' });
        }

        const plannedDistanceKm = rawDist ? Number(rawDist) : null;
        if (plannedDistanceKm !== null && (!Number.isFinite(plannedDistanceKm) || plannedDistanceKm < 0)) {
          rowIssues.push({ rowNumber, field: 'plannedDistanceKm', severity: 'ERROR', message: 'plannedDistanceKm must be >= 0.' });
        }
        const estimatedDurationMin = rawDur ? Number.parseInt(rawDur, 10) : null;
        if (
          rawDur &&
          (!/^\d+$/.test(rawDur) || estimatedDurationMin === null || estimatedDurationMin < 1)
        ) {
          rowIssues.push({ rowNumber, field: 'estimatedDurationMin', severity: 'ERROR', message: 'estimatedDurationMin must be >= 1.' });
        }

        Object.assign(normalized, {
          name,
          originLabel,
          destinationLabel,
          plannedDistanceKm,
          estimatedDurationMin,
        });

        if (rowIssues.length === 0) {
          const nameKey = name.toLowerCase();
          if (seenKeysInFile.has(nameKey)) {
            rowIssues.push({ rowNumber, field: 'name', severity: 'DUPLICATE', message: `Duplicate route "${name}" inside import file.` });
          } else if (existingRouteNames.has(nameKey)) {
            rowIssues.push({ rowNumber, field: 'name', severity: 'DUPLICATE', message: `Route "${name}" already exists in organization.` });
          } else {
            seenKeysInFile.add(nameKey);
          }
        }
      }

      issues.push(...rowIssues);
      const hasError = rowIssues.some((i) => i.severity === 'ERROR');
      const hasDuplicate = rowIssues.some((i) => i.severity === 'DUPLICATE');
      previewRows.push({
        rowNumber,
        status: hasError ? 'ERROR' : hasDuplicate ? 'DUPLICATE' : 'VALID',
        normalizedValues: normalized,
        issues: rowIssues,
      });
    }

    return { previewRows, issues };
  }

  async executeImport(
    auth: AuthContext,
    jobId: string,
    dto: ExecuteImportDto,
  ): Promise<ImportJobView> {
    const skipDuplicates = dto.skipDuplicates !== false;
    let entityTypeForFailure: ImportEntityType | null = null;

    try {
      return await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
        const job = await tx.dataImportJob.findFirst({
          where: { id: jobId, organizationId: auth.organizationId },
        });
        if (!job) {
          throw new NotFoundException('Import job not found.');
        }

        const entityType = job.entityType as unknown as ImportEntityType;
        entityTypeForFailure = entityType;
        this.assertWritePermission(auth, entityType);

        if (job.status !== PrismaImportJobStatus.PREVIEWED) {
          throw new ConflictException(`Import job is already ${job.status} and cannot be executed again.`);
        }

        const previewRows = Array.isArray(job.normalizedRowsJson)
          ? (job.normalizedRowsJson as unknown as ImportPreviewRow[])
          : [];
        const summary = job.summaryJson as unknown as ImportJobSummary;

        if (summary.errorRows > 0) {
          throw new BadRequestException(
            `Cannot execute import with ${summary.errorRows} validation error(s). Resolve errors and upload a corrected file.`,
          );
        }
        if (summary.duplicateRows > 0 && !skipDuplicates) {
          throw new ConflictException(
            `Import contains ${summary.duplicateRows} duplicate row(s). Enable skipDuplicates or remove duplicates.`,
          );
        }

        const validRows = previewRows.filter((r) => r.status === 'VALID');
        if (validRows.length === 0) {
          throw new BadRequestException('No valid non-duplicate rows remain to import.');
        }

        if (entityType === ImportEntityType.VEHICLES) {
          await this.entitlementService.assertVehicleCapacityForBatch(
            auth.organizationId,
            validRows.length,
            tx,
          );
        }

        const createdIds: string[] = [];
        for (const row of validRows) {
          const vals = row.normalizedValues;
          if (entityType === ImportEntityType.VEHICLES) {
            const created = await tx.vehicle.create({
              data: {
                organizationId: auth.organizationId,
                registrationNumber: String(vals['registrationNumber']),
                name: String(vals['name']),
                vehicleType: String(vals['vehicleType']),
                manufacturer: String(vals['manufacturer']),
                model: String(vals['model']),
                year: Number(vals['year']),
                fuelType: String(vals['fuelType']) as PrismaFuelType,
                odometerKm: Number(vals['odometerKm'] ?? 0),
                insurancePolicyNo: vals['insurancePolicyNo'] ? String(vals['insurancePolicyNo']) : null,
                insuranceExpiry: vals['insuranceExpiry'] ? new Date(String(vals['insuranceExpiry'])) : null,
              },
              select: { id: true },
            });
            createdIds.push(created.id);
          } else if (entityType === ImportEntityType.DRIVERS) {
            const created = await tx.driver.create({
              data: {
                organizationId: auth.organizationId,
                employeeId: String(vals['employeeId']),
                fullName: String(vals['fullName']),
                licenceNumber: String(vals['licenceNumber']),
                phone: vals['phone'] ? String(vals['phone']) : null,
                email: vals['email'] ? String(vals['email']) : null,
                licenceCategory: vals['licenceCategory'] ? String(vals['licenceCategory']) : null,
                licenceExpiry: vals['licenceExpiry'] ? new Date(String(vals['licenceExpiry'])) : null,
                emergencyContact: vals['emergencyContact'] ? String(vals['emergencyContact']) : null,
              },
              select: { id: true },
            });
            createdIds.push(created.id);
          } else if (entityType === ImportEntityType.FUEL_RECORDS) {
            const created = await tx.fuelRecord.create({
              data: {
                organizationId: auth.organizationId,
                vehicleId: String(vals['vehicleId']),
                driverId: vals['driverId'] ? String(vals['driverId']) : null,
                liters: Number(vals['liters']),
                costAmount: Number(vals['costAmount']),
                odometerKm: Number(vals['odometerKm']),
                currency: String(vals['currency'] ?? 'USD'),
                stationName: vals['stationName'] ? String(vals['stationName']) : null,
                dataSource: String(vals['dataSource']) as PrismaFuelDataSource,
                recordedAt: new Date(String(vals['recordedAt'])),
                isEstimated: false,
              },
              select: { id: true },
            });
            createdIds.push(created.id);
          } else {
            const created = await tx.route.create({
              data: {
                organizationId: auth.organizationId,
                name: String(vals['name']),
                originLabel: String(vals['originLabel']),
                destinationLabel: String(vals['destinationLabel']),
                plannedDistanceKm:
                  vals['plannedDistanceKm'] !== null && vals['plannedDistanceKm'] !== undefined
                    ? Number(vals['plannedDistanceKm'])
                    : null,
                estimatedDurationMin:
                  vals['estimatedDurationMin'] !== null && vals['estimatedDurationMin'] !== undefined
                    ? Number(vals['estimatedDurationMin'])
                    : null,
              },
              select: { id: true },
            });
            createdIds.push(created.id);
          }
        }

        const updatedSummary: ImportJobSummary = {
          ...summary,
          importedRows: createdIds.length,
          skippedDuplicateRows: summary.duplicateRows,
        };

        const updatedJob = await tx.dataImportJob.update({
          where: { id: job.id },
          data: {
            status: PrismaImportJobStatus.COMPLETED,
            summaryJson: updatedSummary as unknown as Prisma.InputJsonValue,
            importedRecordIdsJson: createdIds as unknown as Prisma.InputJsonValue,
            normalizedRowsJson: Prisma.JsonNull,
            executedAt: new Date(),
          },
        });

        await this.auditService.record(
          {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'DATA_IMPORT_COMPLETED',
            resourceType: 'DataImportJob',
            resourceId: job.id,
            metadata: {
              entityType,
              importedCount: createdIds.length,
              skippedDuplicates: summary.duplicateRows,
            },
          },
          tx,
        );

        return this.toJobView(updatedJob);
      });
    } catch (err) {
      if ((err as { code?: string } | null)?.code === 'P2002') {
        await this.markJobFailed(auth, jobId, entityTypeForFailure, 'Concurrent duplicate record detected during import commit; entire batch rolled back.');
        throw new ConflictException(
          'Concurrent duplicate record detected during import commit; entire batch was safely rolled back.',
        );
      }
      throw err;
    }
  }

  private async markJobFailed(
    auth: AuthContext,
    jobId: string,
    entityType: ImportEntityType | null,
    reason: string,
  ): Promise<void> {
    await this.prisma
      .runInTenantTransaction(auth.organizationId, async (tx) => {
        await tx.dataImportJob.updateMany({
          where: {
            id: jobId,
            organizationId: auth.organizationId,
            status: PrismaImportJobStatus.PREVIEWED,
          },
          data: {
            status: PrismaImportJobStatus.FAILED,
            normalizedRowsJson: Prisma.JsonNull,
            errorsJson: [{ rowNumber: 0, field: 'batch', severity: 'ERROR', message: reason }] as unknown as Prisma.InputJsonValue,
          },
        });
        await this.auditService.record(
          {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'DATA_IMPORT_FAILED',
            resourceType: 'DataImportJob',
            resourceId: jobId,
            metadata: { entityType, reason },
          },
          tx,
        );
      })
      .catch(() => undefined);
  }

  async rollbackImport(auth: AuthContext, jobId: string): Promise<ImportJobView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const job = await tx.dataImportJob.findFirst({
        where: { id: jobId, organizationId: auth.organizationId },
      });
      if (!job) {
        throw new NotFoundException('Import job not found.');
      }

      const entityType = job.entityType as unknown as ImportEntityType;
      this.assertWritePermission(auth, entityType);

      if (job.status !== PrismaImportJobStatus.COMPLETED) {
        throw new ConflictException('Only COMPLETED import jobs can be rolled back.');
      }

      const importedIds = Array.isArray(job.importedRecordIdsJson)
        ? (job.importedRecordIdsJson as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];

      if (importedIds.length > 0) {
        if (entityType === ImportEntityType.VEHICLES) {
          const [assignments, trips, fuel, maintRecs, maintSched, devices] = await Promise.all([
            tx.vehicleAssignment.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
            tx.trip.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
            tx.fuelRecord.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
            tx.maintenanceRecord.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
            tx.maintenanceSchedule.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
            tx.gpsDevice.count({ where: { organizationId: auth.organizationId, vehicleId: { in: importedIds } } }),
          ]);
          if (assignments + trips + fuel + maintRecs + maintSched + devices > 0) {
            throw new ConflictException(
              'Cannot roll back vehicle import because operational records (trips, assignments, fuel, maintenance, or GPS devices) already reference imported vehicles.',
            );
          }
          await tx.vehicle.deleteMany({
            where: { organizationId: auth.organizationId, id: { in: importedIds } },
          });
        } else if (entityType === ImportEntityType.DRIVERS) {
          const [assignments, trips, fuel] = await Promise.all([
            tx.vehicleAssignment.count({ where: { organizationId: auth.organizationId, driverId: { in: importedIds } } }),
            tx.trip.count({ where: { organizationId: auth.organizationId, driverId: { in: importedIds } } }),
            tx.fuelRecord.count({ where: { organizationId: auth.organizationId, driverId: { in: importedIds } } }),
          ]);
          if (assignments + trips + fuel > 0) {
            throw new ConflictException(
              'Cannot roll back driver import because assignments, trips, or fuel records already reference imported drivers.',
            );
          }
          await tx.driver.deleteMany({
            where: { organizationId: auth.organizationId, id: { in: importedIds } },
          });
        } else if (entityType === ImportEntityType.FUEL_RECORDS) {
          await tx.fuelRecord.deleteMany({
            where: { organizationId: auth.organizationId, id: { in: importedIds } },
          });
        } else {
          const trips = await tx.trip.count({
            where: { organizationId: auth.organizationId, routeId: { in: importedIds } },
          });
          if (trips > 0) {
            throw new ConflictException(
              'Cannot roll back route import because trips already reference imported routes.',
            );
          }
          await tx.route.deleteMany({
            where: { organizationId: auth.organizationId, id: { in: importedIds } },
          });
        }
      }

      const updated = await tx.dataImportJob.update({
        where: { id: job.id },
        data: {
          status: PrismaImportJobStatus.ROLLED_BACK,
          importedRecordIdsJson: Prisma.JsonNull,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DATA_IMPORT_ROLLED_BACK',
          resourceType: 'DataImportJob',
          resourceId: job.id,
          metadata: { entityType, rolledBackCount: importedIds.length },
        },
        tx,
      );

      return this.toJobView(updated);
    });
  }

  async listJobs(auth: AuthContext): Promise<ImportJobView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const jobs = await tx.dataImportJob.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return jobs.map((j) => this.toJobView(j));
    });
  }

  async getJob(auth: AuthContext, jobId: string): Promise<ImportJobView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const job = await tx.dataImportJob.findFirst({
        where: { id: jobId, organizationId: auth.organizationId },
      });
      if (!job) throw new NotFoundException('Import job not found.');
      const preview = Array.isArray(job.normalizedRowsJson)
        ? (job.normalizedRowsJson as unknown as ImportPreviewRow[]).slice(0, 100)
        : undefined;
      return this.toJobView(job, preview);
    });
  }

  async getErrorReportCsv(auth: AuthContext, jobId: string): Promise<{ filename: string; csv: string }> {
    const job = await this.getJob(auth, jobId);
    const lines = ['"rowNumber","severity","field","message"'];
    for (const issue of job.issues) {
      lines.push(
        [
          sanitizeSpreadsheetCell(String(issue.rowNumber)),
          sanitizeSpreadsheetCell(issue.severity),
          sanitizeSpreadsheetCell(issue.field),
          sanitizeSpreadsheetCell(issue.message),
        ].join(','),
      );
    }
    return {
      filename: `import-errors-${job.id.slice(0, 8)}.csv`,
      csv: lines.join('\r\n'),
    };
  }

  private toJobView(
    job: {
      id: string;
      organizationId: string;
      entityType: PrismaImportEntityType;
      sourceFormat: PrismaImportSourceFormat;
      fileName: string;
      fileSha256: string;
      status: PrismaImportJobStatus;
      detectedHeadersJson: unknown;
      columnMappingJson: unknown;
      summaryJson: unknown;
      errorsJson: unknown;
      importedRecordIdsJson: unknown;
      executedAt: Date | null;
      createdAt: Date;
    },
    previewRows?: ImportPreviewRow[],
  ): ImportJobView {
    const importedIds = Array.isArray(job.importedRecordIdsJson)
      ? job.importedRecordIdsJson
      : [];
    return {
      id: job.id,
      organizationId: job.organizationId,
      entityType: job.entityType as unknown as ImportEntityType,
      sourceFormat: job.sourceFormat as unknown as ImportSourceFormat,
      fileName: job.fileName,
      fileSha256: job.fileSha256,
      status: job.status as unknown as ImportJobStatus,
      detectedHeaders: Array.isArray(job.detectedHeadersJson)
        ? (job.detectedHeadersJson as string[])
        : [],
      columnMapping:
        job.columnMappingJson && typeof job.columnMappingJson === 'object'
          ? (job.columnMappingJson as Record<string, string>)
          : {},
      summary: job.summaryJson as ImportJobSummary,
      issues: Array.isArray(job.errorsJson) ? (job.errorsJson as ImportRowIssue[]) : [],
      ...(previewRows ? { previewRows } : {}),
      importedRecordCount: importedIds.length,
      executedAt: job.executedAt?.toISOString() ?? null,
      createdAt: job.createdAt.toISOString(),
    };
  }
}
