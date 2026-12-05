import { Injectable, Logger } from '@nestjs/common';
import {
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  TelemetryDataSource as PrismaTelemetryDataSource,
} from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  DeviceConnectionStatus,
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

      const result = await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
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
          },
        });

        if (!device || !device.vehicleId) {
          return { status: 'UNPAIRED' as const };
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
          return { status: 'DUPLICATE' as const };
        }

        const isSimulated = reading.isSimulated || device.isSimulated;
        const speedKmh = reading.speedKmh ?? 0;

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
            dataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
            isSimulated,
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            recordedAt,
          },
        });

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
              dataSource: reading.dataSource as unknown as PrismaTelemetryDataSource,
              isSimulated,
              connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
              recordedAt,
            },
          });
        }

        await tx.gpsDevice.update({
          where: { id: device.id },
          data: {
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: recordedAt,
          },
        });

        await tx.integrationConfig.update({
          where: { id: integrationConfigId },
          data: { lastSyncedAt: new Date() },
        });

        const normalized: NormalizedTelemetry = {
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
          recordedAt: recordedAt.toISOString(),
          dataSource: reading.dataSource as TelemetryDataSource,
          isSimulated,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        };

        return { status: 'ACCEPTED' as const, normalized };
      });

      if (result.status === 'UNPAIRED') {
        rejected++;
        continue;
      }
      if (result.status === 'DUPLICATE') {
        duplicates++;
        continue;
      }

      accepted++;
      telemetryOut.push(result.normalized);
      this.telemetryGateway.broadcastTelemetry(organizationId, result.normalized);

      await this.geofencesService.evaluateTelemetryPoint(
        organizationId,
        result.normalized.vehicleId,
        { lat: result.normalized.latitude, lng: result.normalized.longitude },
        recordedAt,
      );

      if (result.normalized.speedKmh > SPEED_ALERT_THRESHOLD_KMH) {
        await this.alertsService.createOrDeduplicate({
          organizationId,
          vehicleId: result.normalized.vehicleId,
          type: AlertType.SPEED_THRESHOLD,
          priority: AlertPriority.HIGH,
          dedupKey: `speed:${result.normalized.vehicleId}:${recordedAt.toISOString().slice(0, 15)}`,
          description: `Vehicle speed ${result.normalized.speedKmh} km/h exceeded threshold (${SPEED_ALERT_THRESHOLD_KMH} km/h).`,
        });
      }
    }

    return { accepted, duplicates, rejected, telemetry: telemetryOut };
  }
}
