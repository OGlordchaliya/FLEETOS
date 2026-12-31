import { Injectable, Logger } from '@nestjs/common';
import {
  DataOrigin as PrismaDataOrigin,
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
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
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
          dataOrigin: true,
          lastTelemetryAt: true,
          integrationConfig: {
            select: {
              status: true,
              organization: {
                select: {
                  status: true,
                },
              },
            },
          },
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

      const configInactive =
        device?.integrationConfig?.status !== undefined &&
        device.integrationConfig.status !== 'ACTIVE';
      const orgSuspended =
        device?.integrationConfig?.organization?.status === 'SUSPENDED';

      if (!device || configInactive || orgSuspended) {
        rejected++;
        continue;
      }

      const targetVehicleId = device.vehicleId ?? null;
      if (targetVehicleId) {
        if (
          !device.vehicle ||
          device.vehicle.organizationId !== organizationId ||
          device.vehicle.archivedAt !== null ||
          device.vehicle.status === VehicleStatus.ARCHIVED
        ) {
          rejected++;
          continue;
        }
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

      const dataOrigin = device.dataOrigin ?? PrismaDataOrigin.PRODUCTION;
      const isSimulated =
        reading.isSimulated ||
        device.isSimulated ||
        dataOrigin === PrismaDataOrigin.DEMONSTRATION;
      const speedKmh = reading.speedKmh ?? 0;
      const ingestProtocol =
        reading.ingestProtocol ??
        (isSimulated ? IngestProtocol.SIMULATOR : IngestProtocol.WEBHOOK);
      const sensorsJson =
        reading.sensors && Object.keys(reading.sensors).length > 0
          ? (reading.sensors as Prisma.InputJsonValue)
          : undefined;
      const receivedAt = new Date();

      const inserted = await tx.telemetryEvent.createMany({
        data: [
          {
            organizationId,
            vehicleId: targetVehicleId,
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
            dataOrigin,
            isSimulated,
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            recordedAt,
            receivedAt,
          },
        ],
        skipDuplicates: true,
      });

      if (inserted.count === 0) {
        // Concurrent workers colliding on (deviceId, recordedAt) skip cleanly without PostgreSQL 23505 -> 25P02 TX abort.
        duplicates++;
        continue;
      }

      // Out-of-order guard: only overwrite VehicleLocation when device is mapped to an active vehicle.
      if (targetVehicleId) {
        const currentLocation = await tx.vehicleLocation.findUnique({
          where: { vehicleId: targetVehicleId },
          select: { recordedAt: true },
        });

        if (!currentLocation || recordedAt >= currentLocation.recordedAt) {
          await tx.vehicleLocation.upsert({
            where: { vehicleId: targetVehicleId },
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
              dataOrigin,
              isSimulated,
              connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
              recordedAt,
            },
            create: {
              organizationId,
              vehicleId: targetVehicleId,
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
              dataOrigin,
              isSimulated,
              connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
              recordedAt,
            },
          });
        }
      }

      if (!device.lastTelemetryAt || recordedAt >= device.lastTelemetryAt) {
        await tx.gpsDevice.update({
          where: { id: device.id },
          data: {
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: recordedAt,
            lastLatitude: reading.latitude,
            lastLongitude: reading.longitude,
            lastSpeedKmh: speedKmh,
            lastHeading: reading.heading ?? null,
            lastIgnitionOn: reading.ignitionOn ?? null,
            lastOdometerKm: reading.odometerKm ?? null,
            lastAccuracyMeters: reading.accuracyMeters ?? null,
            lastFuelLevelPct: reading.fuelLevelPct ?? null,
            ...(sensorsJson !== undefined ? { lastSensorsJson: sensorsJson } : {}),
            lastIngestProtocol: ingestProtocol,
            lastDataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
          },
        });
      }

      accepted++;
      if (targetVehicleId) {
        telemetryOut.push({
          vehicleId: targetVehicleId,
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
    }

    if ((accepted > 0 || duplicates > 0) && typeof tx.integrationConfig?.update === 'function') {
      await tx.integrationConfig.update({
        where: { id: integrationConfigId },
        data: { lastSyncedAt: new Date() },
      });
    }

    return { accepted, duplicates, rejected, telemetry: telemetryOut };
  }

  async emitPostCommitEffects(
    organizationId: string,
    outcome: IngestOutcome,
  ): Promise<void> {
    for (const point of outcome.telemetry) {
      // Isolate each side effect per point so a transient error never drops broadcasts, geofences,
      // or speeding alerts for subsequent readings in the same already-committed batch.
      try {
        this.telemetryGateway.broadcastTelemetry(organizationId, point);
      } catch (error) {
        this.logger.warn(
          `Telemetry broadcast failed for vehicle ${point.vehicleId}: ${sanitizeConnectionErrorMessage(error)}`,
        );
      }

      const recordedAt = new Date(point.recordedAt);
      try {
        await this.geofencesService.evaluateTelemetryPoint(
          organizationId,
          point.vehicleId,
          { lat: point.latitude, lng: point.longitude },
          recordedAt,
        );
      } catch (error) {
        this.logger.warn(
          `Geofence evaluation failed for vehicle ${point.vehicleId}: ${sanitizeConnectionErrorMessage(error)}`,
        );
      }

      if (point.speedKmh > SPEED_ALERT_THRESHOLD_KMH) {
        try {
          await this.alertsService.createOrDeduplicate({
            organizationId,
            vehicleId: point.vehicleId,
            type: AlertType.SPEED_THRESHOLD,
            priority: AlertPriority.HIGH,
            dedupKey: `speed:${point.vehicleId}:${recordedAt.toISOString().slice(0, 15)}`,
            description: `Vehicle speed ${point.speedKmh} km/h exceeded threshold (${SPEED_ALERT_THRESHOLD_KMH} km/h).`,
          });
        } catch (error) {
          this.logger.warn(
            `Speed alert creation failed for vehicle ${point.vehicleId}: ${sanitizeConnectionErrorMessage(error)}`,
          );
        }
      }
    }
  }
}
