import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AlertPriority,
  AlertType,
  DataOrigin as PrismaDataOrigin,
  DeviceConnectionStatus,
  FuelDataSource,
  FuelType,
  HardwareOwnershipMode,
  MaintenanceStatus,
  MaintenanceType,
  Prisma,
  TelemetryDataSource,
  TripStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  type CleanupDemoDataResult,
  type DemoDataStatusView,
  type ProvisionDemoDataResult,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DemoDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    private readonly auditService: AuditService,
  ) {}

  private async buildStatus(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<DemoDataStatusView> {
    const [
      demoVehicles,
      prodVehicles,
      demoDrivers,
      demoRoutes,
      demoTrips,
      demoDevices,
      demoTelemetry,
      demoFuel,
      demoMaint,
      demoAlerts,
    ] = await Promise.all([
      tx.vehicle.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.vehicle.count({
        where: {
          organizationId,
          status: { not: VehicleStatus.ARCHIVED },
          dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
        },
      }),
      tx.driver.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.route.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.trip.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.gpsDevice.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.telemetryEvent.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.fuelRecord.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.maintenanceRecord.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
      tx.alert.count({
        where: { organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
      }),
    ]);

    const total =
      demoVehicles +
      demoDrivers +
      demoRoutes +
      demoTrips +
      demoDevices +
      demoTelemetry +
      demoFuel +
      demoMaint +
      demoAlerts;

    return {
      organizationId,
      hasDemoData: total > 0,
      hasProductionData: prodVehicles > 0,
      counts: {
        vehicles: demoVehicles,
        drivers: demoDrivers,
        routes: demoRoutes,
        trips: demoTrips,
        gpsDevices: demoDevices,
        telemetryEvents: demoTelemetry,
        fuelRecords: demoFuel,
        maintenanceRecords: demoMaint,
        alerts: demoAlerts,
        total,
      },
      notice:
        total > 0
          ? 'Demonstration data is isolated under DataOrigin=DEMONSTRATION (telemetry is explicitly tagged isSimulated=true).'
          : 'No synthetic demonstration records present in this organization.',
    };
  }

  async getStatus(auth: AuthContext): Promise<DemoDataStatusView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      this.buildStatus(tx, auth.organizationId),
    );
  }

  async provisionDemoData(auth: AuthContext): Promise<ProvisionDemoDataResult> {
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.ENABLE_DEMO_DATA_PROVISION === 'false'
    ) {
      throw new ForbiddenException(
        'Synthetic demonstration data provisioning is disabled in this production deployment.',
      );
    }

    const now = new Date();
    const minAgo = (mins: number) => new Date(now.getTime() - mins * 60_000);

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const current = await this.buildStatus(tx, auth.organizationId);
      if (current.hasDemoData) {
        throw new ConflictException(
          'Demonstration data is already provisioned for this organization. Clear existing demo data first.',
        );
      }

      const simProvider = await tx.gpsProvider.findUnique({ where: { code: 'SIMULATOR' } });
      if (!simProvider) {
        throw new NotFoundException('SIMULATOR GPS provider seed is required before provisioning demo data.');
      }

      const integrationConfig = await tx.integrationConfig.create({
        data: {
          organizationId: auth.organizationId,
          providerId: simProvider.id,
          name: '[DEMO] FleetOS Synthetic Simulator',
          ownershipMode: HardwareOwnershipMode.FLEETOS_MANAGED,
          credentialsEncrypted: this.encryptionService.encryptSecret(
            JSON.stringify({ mode: 'dev_simulator' }),
            `${auth.organizationId}:SIMULATOR`,
          ),
          status: 'ACTIVE',
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          lastSyncedAt: now,
        },
      });

      const suffix = auth.organizationId.slice(0, 4).toUpperCase();
      const [vLive, vMaint, vStale, vUnavail, vLastKnown] = await Promise.all([
        tx.vehicle.create({
          data: {
            organizationId: auth.organizationId,
            registrationNumber: `DEMO-${suffix}-01`,
            name: '[DEMO] Long-Haul Alpha',
            vehicleType: 'Heavy Truck',
            manufacturer: 'Tata Motors',
            model: 'Prima 5530',
            year: 2025,
            fuelType: FuelType.DIESEL,
            odometerKm: 42510,
            status: VehicleStatus.MOVING,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.vehicle.create({
          data: {
            organizationId: auth.organizationId,
            registrationNumber: `DEMO-${suffix}-02`,
            name: '[DEMO] Regional Bravo (Maint)',
            vehicleType: 'UNSPECIFIED',
            manufacturer: null,
            model: null,
            year: null,
            fuelType: FuelType.DIESEL,
            odometerKm: 18400,
            status: VehicleStatus.MAINTENANCE,
            notes: 'Synthetic demo vehicle illustrating incomplete profile without driver or GPS.',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.vehicle.create({
          data: {
            organizationId: auth.organizationId,
            registrationNumber: `DEMO-${suffix}-03`,
            name: '[DEMO] Cold-Chain Charlie',
            vehicleType: 'Refrigerated Van',
            manufacturer: 'Ashok Leyland',
            model: 'Dost+',
            year: 2024,
            fuelType: FuelType.DIESEL,
            odometerKm: 28120,
            status: VehicleStatus.STOPPED,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.vehicle.create({
          data: {
            organizationId: auth.organizationId,
            registrationNumber: `DEMO-${suffix}-04`,
            name: '[DEMO] Depot Delta (Pending Telemetry)',
            vehicleType: 'Light Commercial',
            manufacturer: 'Mahindra',
            model: 'Bolero Pickup',
            year: 2025,
            fuelType: FuelType.CNG,
            odometerKm: 5200,
            status: VehicleStatus.ACTIVE,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.vehicle.create({
          data: {
            organizationId: auth.organizationId,
            registrationNumber: `DEMO-${suffix}-05`,
            name: '[DEMO] Corridor Echo (Last Known)',
            vehicleType: 'Box Truck',
            manufacturer: 'BharatBenz',
            model: '1217C',
            year: 2024,
            fuelType: FuelType.DIESEL,
            odometerKm: 61900,
            status: VehicleStatus.INACTIVE,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
      ]);

      const [dAlpha, dCharlie, dUnassigned] = await Promise.all([
        tx.driver.create({
          data: {
            organizationId: auth.organizationId,
            employeeId: `DEMO-DRV-${suffix}-1`,
            fullName: '[DEMO] Asha Menon',
            phone: '+91-9800000101',
            licenceNumber: `DEMO-DL-${suffix}-01`,
            licenceExpiry: new Date(now.getTime() + 180 * 86400_000),
            employmentStatus: 'ACTIVE',
            availabilityStatus: 'ON_TRIP',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.driver.create({
          data: {
            organizationId: auth.organizationId,
            employeeId: `DEMO-DRV-${suffix}-2`,
            fullName: '[DEMO] Kabir Kulkarni',
            phone: '+91-9800000102',
            licenceNumber: `DEMO-DL-${suffix}-02`,
            licenceExpiry: new Date(now.getTime() + 120 * 86400_000),
            employmentStatus: 'ACTIVE',
            availabilityStatus: 'AVAILABLE',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.driver.create({
          data: {
            organizationId: auth.organizationId,
            employeeId: `DEMO-DRV-${suffix}-3`,
            fullName: '[DEMO] Priya Nair (Incomplete Onboarding)',
            phone: null,
            licenceNumber: null,
            employmentStatus: 'ACTIVE',
            availabilityStatus: 'AVAILABLE',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
      ]);

      await tx.vehicleAssignment.createMany({
        data: [
          { organizationId: auth.organizationId, vehicleId: vLive.id, driverId: dAlpha.id, isActive: true },
          { organizationId: auth.organizationId, vehicleId: vStale.id, driverId: dCharlie.id, isActive: true },
        ],
      });

      const liveTs = minAgo(1);
      const staleTs = minAgo(12);
      const lastKnownTs = minAgo(150);
      const unmappedTs = minAgo(2);

      const [devLive, devStale, devLastKnown, devUnpaired, devPending] = await Promise.all([
        tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: integrationConfig.id,
            vehicleId: vLive.id,
            deviceIdentifier: `DEMO-GPS-${suffix}-LIVE`,
            hardwareModel: 'Synthetic Sim Tracker (LIVE)',
            connectionStatus: DeviceConnectionStatus.ONLINE,
            lastTelemetryAt: liveTs,
            lastLatitude: 19.076,
            lastLongitude: 72.8777,
            lastSpeedKmh: 58,
            lastHeading: 112,
            lastIgnitionOn: true,
            lastDataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
          },
        }),
        tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: integrationConfig.id,
            vehicleId: vStale.id,
            deviceIdentifier: `DEMO-GPS-${suffix}-STALE`,
            hardwareModel: 'Synthetic Sim Tracker (STALE)',
            connectionStatus: DeviceConnectionStatus.STALE,
            lastTelemetryAt: staleTs,
            lastLatitude: 18.6298,
            lastLongitude: 73.7997,
            lastSpeedKmh: 0,
            lastHeading: 45,
            lastIgnitionOn: false,
            lastDataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
          },
        }),
        tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: integrationConfig.id,
            vehicleId: vLastKnown.id,
            deviceIdentifier: `DEMO-GPS-${suffix}-LKNOWN`,
            hardwareModel: 'Synthetic Sim Tracker (LAST_KNOWN)',
            connectionStatus: DeviceConnectionStatus.OFFLINE,
            lastTelemetryAt: lastKnownTs,
            lastLatitude: 19.2952,
            lastLongitude: 73.0544,
            lastSpeedKmh: 0,
            lastHeading: 210,
            lastIgnitionOn: false,
            lastDataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
          },
        }),
        tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: integrationConfig.id,
            vehicleId: null,
            deviceIdentifier: `DEMO-GPS-${suffix}-UNMAPPED`,
            hardwareModel: 'Synthetic Unassigned Tracker',
            connectionStatus: DeviceConnectionStatus.ONLINE,
            lastTelemetryAt: unmappedTs,
            lastLatitude: 18.949,
            lastLongitude: 72.9526,
            lastSpeedKmh: 42,
            lastHeading: 90,
            lastIgnitionOn: true,
            lastDataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
          },
        }),
        tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: integrationConfig.id,
            vehicleId: vUnavail.id,
            deviceIdentifier: `DEMO-GPS-${suffix}-PENDING`,
            hardwareModel: 'Synthetic Pending Tracker',
            connectionStatus: DeviceConnectionStatus.UNCONFIGURED,
            lastTelemetryAt: null,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
          },
        }),
      ]);

      await tx.vehicleLocation.createMany({
        data: [
          {
            organizationId: auth.organizationId,
            vehicleId: vLive.id,
            deviceId: devLive.id,
            latitude: 19.076,
            longitude: 72.8777,
            speedKmh: 58,
            heading: 112,
            ignitionOn: true,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.ONLINE,
            recordedAt: liveTs,
          },
          {
            organizationId: auth.organizationId,
            vehicleId: vStale.id,
            deviceId: devStale.id,
            latitude: 18.6298,
            longitude: 73.7997,
            speedKmh: 0,
            heading: 45,
            ignitionOn: false,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.STALE,
            recordedAt: staleTs,
          },
          {
            organizationId: auth.organizationId,
            vehicleId: vLastKnown.id,
            deviceId: devLastKnown.id,
            latitude: 19.2952,
            longitude: 73.0544,
            speedKmh: 0,
            heading: 210,
            ignitionOn: false,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.OFFLINE,
            recordedAt: lastKnownTs,
          },
        ],
      });

      await tx.telemetryEvent.createMany({
        data: [
          {
            organizationId: auth.organizationId,
            vehicleId: vLive.id,
            deviceId: devLive.id,
            latitude: 19.076,
            longitude: 72.8777,
            speedKmh: 58,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.ONLINE,
            recordedAt: liveTs,
          },
          {
            organizationId: auth.organizationId,
            vehicleId: vStale.id,
            deviceId: devStale.id,
            latitude: 18.6298,
            longitude: 73.7997,
            speedKmh: 0,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.STALE,
            recordedAt: staleTs,
          },
          {
            organizationId: auth.organizationId,
            vehicleId: vLastKnown.id,
            deviceId: devLastKnown.id,
            latitude: 19.2952,
            longitude: 73.0544,
            speedKmh: 0,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.OFFLINE,
            recordedAt: lastKnownTs,
          },
          {
            organizationId: auth.organizationId,
            vehicleId: null,
            deviceId: devUnpaired.id,
            latitude: 18.949,
            longitude: 72.9526,
            speedKmh: 42,
            dataSource: TelemetryDataSource.SIMULATOR,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            isSimulated: true,
            connectionStatus: DeviceConnectionStatus.ONLINE,
            recordedAt: unmappedTs,
          },
        ],
      });

      const [route1, route2] = await Promise.all([
        tx.route.create({
          data: {
            organizationId: auth.organizationId,
            name: '[DEMO] JNPT Port → Bhiwandi Hub',
            originLabel: 'JNPT Terminal',
            destinationLabel: 'Bhiwandi Logistics Park',
            plannedDistanceKm: 54,
            estimatedDurationMin: 110,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.route.create({
          data: {
            organizationId: auth.organizationId,
            name: '[DEMO] Pune Hub → Nashik Depot',
            originLabel: 'Chakan Industrial Estate',
            destinationLabel: 'Nashik ICD',
            plannedDistanceKm: 212,
            estimatedDurationMin: 300,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
      ]);

      await Promise.all([
        tx.trip.create({
          data: {
            organizationId: auth.organizationId,
            routeId: route1.id,
            vehicleId: vLive.id,
            driverId: dAlpha.id,
            status: TripStatus.IN_PROGRESS,
            origin: '[DEMO] JNPT Terminal',
            destination: '[DEMO] Bhiwandi Logistics Park',
            plannedDeparture: minAgo(60),
            expectedArrival: new Date(now.getTime() + 90 * 60_000),
            actualDeparture: minAgo(55),
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.trip.create({
          data: {
            organizationId: auth.organizationId,
            routeId: route1.id,
            vehicleId: vStale.id,
            driverId: dCharlie.id,
            status: TripStatus.COMPLETED,
            origin: '[DEMO] JNPT Terminal',
            destination: '[DEMO] Talegaon Depot',
            plannedDeparture: minAgo(600),
            expectedArrival: minAgo(360),
            actualDeparture: minAgo(590),
            actualArrival: minAgo(380),
            distanceTravelledKm: 98.4,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.trip.create({
          data: {
            organizationId: auth.organizationId,
            routeId: route2.id,
            vehicleId: null,
            driverId: null,
            status: TripStatus.PLANNED,
            origin: '[DEMO] Chakan Hub',
            destination: '[DEMO] Nashik ICD',
            plannedDeparture: new Date(now.getTime() + 180 * 60_000),
            expectedArrival: new Date(now.getTime() + 480 * 60_000),
            notes: 'Synthetic planned trip awaiting both vehicle and driver assignments.',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.trip.create({
          data: {
            organizationId: auth.organizationId,
            routeId: null,
            vehicleId: vUnavail.id,
            driverId: null,
            status: TripStatus.PLANNED,
            origin: '[DEMO] Panvel Yard',
            destination: '[DEMO] Kalamboli Steel Market',
            plannedDeparture: new Date(now.getTime() + 240 * 60_000),
            expectedArrival: new Date(now.getTime() + 360 * 60_000),
            notes: 'Synthetic partial trip awaiting driver assignment.',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
      ]);

      await tx.fuelRecord.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: vLive.id,
          driverId: dAlpha.id,
          liters: 85,
          costAmount: 8160,
          currency: 'INR',
          odometerKm: 42100,
          stationName: '[DEMO] Highway Fuel Plaza',
          dataSource: FuelDataSource.MANUAL_ENTRY,
          isEstimated: true,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
        },
      });

      await tx.maintenanceRecord.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: vMaint.id,
          type: MaintenanceType.PREVENTIVE,
          status: MaintenanceStatus.IN_PROGRESS,
          description: '[DEMO] Synthetic 20,000 km brake & axle inspection',
          serviceProvider: 'Demo Service Bay',
          partsCost: 2400,
          laborCost: 1100,
          totalCost: 3500,
          downtimeHours: 6,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
        },
      });

      await tx.alert.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: vLastKnown.id,
          driverId: dUnassigned.id,
          type: AlertType.DEVICE_OFFLINE,
          priority: AlertPriority.MEDIUM,
          dedupKey: `demo-offline:${devLastKnown.id}`,
          description: `[DEMO] GPS device ${devLastKnown.deviceIdentifier} is displaying last known historical coordinates only.`,
          dataOrigin: PrismaDataOrigin.DEMONSTRATION,
        },
      });

      // devPending included via created list below; suppress unused check cleanly
      void devPending;

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DEMO_DATA_PROVISIONED',
          resourceType: 'Organization',
          resourceId: auth.organizationId,
          metadata: { vehicles: 5, drivers: 3, devices: 5, trips: 4 },
        },
        tx,
      );

      const status = await this.buildStatus(tx, auth.organizationId);
      return {
        status,
        created: {
          integrationConfigs: 1,
          vehicles: 5,
          drivers: 3,
          gpsDevices: 5,
          routes: 2,
          trips: 4,
          telemetryEvents: 4,
          fuelRecords: 1,
          maintenanceRecords: 1,
          alerts: 1,
        },
      };
    });
  }

  /**
   * Deletes ONLY DataOrigin=DEMONSTRATION rows inside the caller's tenant transaction.
   * Production customer records remain untouched and verified in audit logs.
   */
  async cleanupDemoData(auth: AuthContext): Promise<CleanupDemoDataResult> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const [demoVehicles, demoDrivers, demoTrips] = await Promise.all([
        tx.vehicle.findMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
          select: { id: true },
        }),
        tx.driver.findMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
          select: { id: true },
        }),
        tx.trip.findMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
          select: { id: true },
        }),
      ]);

      const demoVehicleIds = demoVehicles.map((v) => v.id);
      const demoDriverIds = demoDrivers.map((d) => d.id);
      const demoTripIds = demoTrips.map((t) => t.id);

      const [
        alertsDel,
        tripEventsDel,
        tripsDel,
        routesDel,
        telemetryDel,
        locationsDel,
        devicesDel,
        fuelDel,
        maintRecDel,
        maintSchedDel,
        assignmentsDel,
        driversDel,
        vehiclesDel,
        configsDel,
      ] = await Promise.all([
        tx.alert.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        demoTripIds.length > 0
          ? tx.tripEvent.deleteMany({
              where: { organizationId: auth.organizationId, tripId: { in: demoTripIds } },
            })
          : Promise.resolve({ count: 0 }),
        tx.trip.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.route.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.telemetryEvent.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.vehicleLocation.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.gpsDevice.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.fuelRecord.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.maintenanceRecord.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.maintenanceSchedule.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        demoVehicleIds.length > 0 || demoDriverIds.length > 0
          ? tx.vehicleAssignment.deleteMany({
              where: {
                organizationId: auth.organizationId,
                OR: [
                  ...(demoVehicleIds.length > 0 ? [{ vehicleId: { in: demoVehicleIds } }] : []),
                  ...(demoDriverIds.length > 0 ? [{ driverId: { in: demoDriverIds } }] : []),
                ],
              },
            })
          : Promise.resolve({ count: 0 }),
        tx.driver.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.vehicle.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
        tx.integrationConfig.deleteMany({
          where: { organizationId: auth.organizationId, dataOrigin: PrismaDataOrigin.DEMONSTRATION },
        }),
      ]);

      const [prodVehicles, prodDrivers, prodTrips] = await Promise.all([
        tx.vehicle.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          },
        }),
        tx.driver.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          },
        }),
        tx.trip.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: { not: PrismaDataOrigin.DEMONSTRATION },
          },
        }),
      ]);

      const removed = {
        alerts: alertsDel.count,
        tripEvents: tripEventsDel.count,
        trips: tripsDel.count,
        routes: routesDel.count,
        telemetryEvents: telemetryDel.count,
        vehicleLocations: locationsDel.count,
        gpsDevices: devicesDel.count,
        fuelRecords: fuelDel.count,
        maintenanceRecords: maintRecDel.count,
        maintenanceSchedules: maintSchedDel.count,
        assignments: assignmentsDel.count,
        drivers: driversDel.count,
        vehicles: vehiclesDel.count,
        integrationConfigs: configsDel.count,
      };

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DEMO_DATA_CLEANED_UP',
          resourceType: 'Organization',
          resourceId: auth.organizationId,
          metadata: { removed, productionRecordsUntouched: prodVehicles + prodDrivers + prodTrips },
        },
        tx,
      );

      const status = await this.buildStatus(tx, auth.organizationId);
      return {
        removed,
        productionRecordsUntouched: prodVehicles + prodDrivers + prodTrips,
        status,
      };
    });
  }
}
