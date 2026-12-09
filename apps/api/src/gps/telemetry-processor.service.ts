import { Injectable, Logger } from '@nestjs/common';
import {
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  Prisma,
  TelemetryDataSource as PrismaTelemetryDataSource,
  VehicleStatus,
} from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  DeviceConnectionStatus,
  IngestProtocol,
  NormalizedTelemetry,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { AlertsService } from '../alerts/alerts.service';
import { GeofencesService } from '../geofences/geofences.service';
import { PrismaService } from '../prisma/prisma.service';
import type { RawTelemetryReading } from './adapters/gps-provider-adapter.interface';
import { TelemetryGateway } from './telemetry.gateway';
import { validateTelemetryReading } from './telemetry-validator';

export interface IngestOutcome {
  accepted: number;
  duplicates: number;
  rejected: number;
  queued?: number;
  jobId?: string;
  telemetry: NormalizedTelemetry[];
}

const SPEED_ALERT_THRESHOLD_KMH = 120;

@Injectable()
export class TelemetryProcessorService {
  private readonly logger = new Logger(TelemetryProcessorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly geofencesService: GeofencesService,
    private readonly alertsService: AlertsService,
    private readonly telemetryGateway: TelemetryGateway,
  ) {}

  async processReadings(
    organizationId: string,
    integrationConfigId: string,
    readings: readonly RawTelemetryReading[],
  ): Promise<IngestOutcome> {
    const outcome = await this.prisma.runInTenantTransaction(organizationId, (tx) =>
      this.processReadingsInTransaction(tx, organizationId, integrationConfigId, readings),
    );
    await this.emitPostCommitEffects(organizationId, outcome);
    return outcome;
  }

  /**
   * Executes telemetry persistence strictly inside an active caller tenant transaction so webhook receipt
   * insertion and GPS telemetry persistence commit or roll back atomically.
   */
  async processReadingsInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    integrationConfigId: string,
    readings: readonly RawTelemetryReading[],
  ): Promise<IngestOutcome> {
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    const telemetryOut: NormalizedTelemetry[] = [];

    for (const reading of readings) {
      const validation = validateTelemetryReading(reading);
      if (!validation.valid || !validation.recordedAtDate) {
        rejected++;
        this.logger.warn(
          `Rejected telemetry for org=${organizationId} device=${reading.deviceIdentifier}: ${validation.reason}`,
        );
        continue;
      }

      const recordedAt = validation.recordedAtDate;

      const device = await tx.gpsDevice.findFirst({
        where: {
          organizationId,
          integrationConfigId,
          deviceIdentifier: reading.deviceIdentifier.trim(),
        },
        select: {
          id: true,
          vehicleId: true,
          deviceIdentifier: true,
          isSimulated: true,
          lastTelemetryAt: true,
          vehicle: {
            select: {
              id: true,
              organizationId: true,
              archivedAt: true,
              status: true,
            },
          },
        },
      });

      if (
        !device ||
        !device.vehicleId ||
        !device.vehicle ||
        device.vehicle.organizationId !== organizationId ||
        device.vehicle.archivedAt !== null ||
        device.vehicle.status === VehicleStatus.ARCHIVED
      ) {
        rejected++;
        continue;
      }

      const existingEvent = await tx.telemetryEvent.findUnique({
        where: {
          deviceId_recordedAt: {
            deviceId: device.id,
            recordedAt,
          },
        },
        select: { id: true },
      });

      if (existingEvent) {
        duplicates++;
        continue;
      }

      const isSimulated = reading.isSimulated || device.isSimulated;
      const speedKmh = reading.speedKmh ?? 0;
      const ingestProtocol =
        reading.ingestProtocol ??
        (isSimulated ? IngestProtocol.SIMULATOR : IngestProtocol.WEBHOOK);
      const sensorsJson =
        reading.sensors && Object.keys(reading.sensors).length > 0
          ? (reading.sensors as Prisma.InputJsonValue)
          : undefined;
      const receivedAt = new Date();

      try {
        await tx.telemetryEvent.create({
          data: {
            organizationId,
            vehicleId: device.vehicleId,
            deviceId: device.id,
            latitude: reading.latitude,
            longitude: reading.longitude,
            speedKmh,
            heading: reading.heading ?? null,
            ignitionOn: reading.ignitionOn ?? null,
            odometerKm: reading.odometerKm ?? null,
            accuracyMeters: reading.accuracyMeters ?? null,
            fuelLevelPct: reading.fuelLevelPct ?? null,
            sensorsJson,
            ingestProtocol,
            dataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
            isSimulated,
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            recordedAt,
            receivedAt,
          },
        });
      } catch (error) {
        // Concurrent BullMQ worker deliveries for identical (deviceId, recordedAt) collide cleanly on P2002.
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
          duplicates++;
          continue;
        }
        throw error;
      }

      // Out-of-order guard: only overwrite latest VehicleLocation if this reading is newer or equal.
      const currentLocation = await tx.vehicleLocation.findUnique({
        where: { vehicleId: device.vehicleId },
        select: { recordedAt: true },
      });

      if (!currentLocation || recordedAt >= currentLocation.recordedAt) {
        await tx.vehicleLocation.upsert({
          where: { vehicleId: device.vehicleId },
          update: {
            deviceId: device.id,
            latitude: reading.latitude,
            longitude: reading.longitude,
            speedKmh,
            heading: reading.heading ?? null,
            ignitionOn: reading.ignitionOn ?? null,
            odometerKm: reading.odometerKm ?? null,
            accuracyMeters: reading.accuracyMeters ?? null,
            fuelLevelPct: reading.fuelLevelPct ?? null,
            sensorsJson: sensorsJson ?? Prisma.DbNull,
            ingestProtocol,
            dataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
            isSimulated,
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            recordedAt,
          },
          create: {
            organizationId,
            vehicleId: device.vehicleId,
            deviceId: device.id,
            latitude: reading.latitude,
            longitude: reading.longitude,
            speedKmh,
            heading: reading.heading ?? null,
            ignitionOn: reading.ignitionOn ?? null,
            odometerKm: reading.odometerKm ?? null,
            accuracyMeters: reading.accuracyMeters ?? null,
            fuelLevelPct: reading.fuelLevelPct ?? null,
            sensorsJson,
            ingestProtocol,
            dataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
            isSimulated,
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            recordedAt,
          },
        });
      }

      if (!device.lastTelemetryAt || recordedAt >= device.lastTelemetryAt) {
        await tx.gpsDevice.update({
          where: { id: device.id },
          data: {
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: recordedAt,
          },
        });
      }

      await tx.integrationConfig.update({
        where: { id: integrationConfigId },
        data: { lastSyncedAt: new Date() },
      });

      accepted++;
      telemetryOut.push({
        vehicleId: device.vehicleId,
        deviceId: device.id,
        deviceIdentifier: device.deviceIdentifier,
        latitude: reading.latitude,
        longitude: reading.longitude,
        speedKmh,
        heading: reading.heading ?? null,
        ignitionOn: reading.ignitionOn ?? null,
        odometerKm: reading.odometerKm ?? null,
        accuracyMeters: reading.accuracyMeters ?? null,
        ...(reading.fuelLevelPct !== undefined ? { fuelLevelPct: reading.fuelLevelPct ?? null } : {}),
        ...(reading.sensors !== undefined ? { sensors: reading.sensors ?? null } : {}),
        ingestProtocol,
        recordedAt: recordedAt.toISOString(),
        receivedAt: receivedAt.toISOString(),
        dataSource: reading.dataSource as TelemetryDataSource,
        isSimulated,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      });
    }

    return { accepted, duplicates, rejected, telemetry: telemetryOut };
  }

  async emitPostCommitEffects(
    organizationId: string,
    outcome: IngestOutcome,
  ): Promise<void> {
    for (const point of outcome.telemetry) {
      this.telemetryGateway.broadcastTelemetry(organizationId, point);

      const recordedAt = new Date(point.recordedAt);
      await this.geofencesService.evaluateTelemetryPoint(
        organizationId,
        point.vehicleId,
        { lat: point.latitude, lng: point.longitude },
        recordedAt,
      );

      if (point.speedKmh > SPEED_ALERT_THRESHOLD_KMH) {
        await this.alertsService.createOrDeduplicate({
          organizationId,
          vehicleId: point.vehicleId,
          type: AlertType.SPEED_THRESHOLD,
          priority: AlertPriority.HIGH,
          dedupKey: `speed:${point.vehicleId}:${recordedAt.toISOString().slice(0, 15)}`,
          description: `Vehicle speed ${point.speedKmh} km/h exceeded threshold (${SPEED_ALERT_THRESHOLD_KMH} km/h).`,
        });
      }
    }
  }
}
