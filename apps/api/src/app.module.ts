import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AiModule } from './ai/ai.module';
import { AlertsModule } from './alerts/alerts.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { FleetOsThrottlerGuard } from './common/throttle/fleetos-throttler.guard';
import { RedisThrottlerStorage } from './common/throttle/redis-throttler.storage';
import { TenantRateLimitGuard } from './common/throttle/tenant-rate-limit.guard';
import { DashboardModule } from './dashboard/dashboard.module';
import { DemoDataModule } from './demo-data/demo-data.module';
import { DocumentsModule } from './documents/documents.module';
import { DriversModule } from './drivers/drivers.module';
import { EntitlementsModule } from './entitlements/entitlements.module';
import { FuelModule } from './fuel/fuel.module';
import { GeofencesModule } from './geofences/geofences.module';
import { GpsModule } from './gps/gps.module';
import { HealthModule } from './health/health.module';
import { ImportsModule } from './imports/imports.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CorrelationMiddleware } from './observability/correlation.middleware';
import { MetricsService } from './observability/metrics.service';
import { ObservabilityModule } from './observability/observability.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueuesCoreModule } from './queues/queues-core.module';
import { QueuesModule } from './queues/queues.module';
import { RedisService } from './queues/redis.service';
import { ReportsModule } from './reports/reports.module';
import { JwtAuthGuard } from './security/guards/jwt-auth.guard';
import { PermissionsGuard } from './security/guards/permissions.guard';
import { TenantContextGuard } from './security/guards/tenant-context.guard';
import { SecurityModule } from './security/security.module';
import { TripsModule } from './trips/trips.module';
import { VehiclesModule } from './vehicles/vehicles.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
    }),
    ObservabilityModule,
    ThrottlerModule.forRootAsync({
      imports: [QueuesCoreModule, ObservabilityModule],
      inject: [RedisService, MetricsService],
      useFactory: (redisService: RedisService, metricsService: MetricsService) => {
        const defaultLimit = Number(process.env.THROTTLE_DEFAULT_LIMIT_PER_MIN ?? 120);
        const windowMs = Number(process.env.THROTTLE_WINDOW_MS ?? 60_000);
        return {
          throttlers: [
            {
              name: 'default',
              ttl: Number.isFinite(windowMs) && windowMs >= 100 ? Math.trunc(windowMs) : 60_000,
              limit: Number.isFinite(defaultLimit) && defaultLimit >= 1 ? Math.trunc(defaultLimit) : 120,
            },
          ],
          storage: new RedisThrottlerStorage(redisService, { metricsService }),
        };
      },
    }),
    PrismaModule,
    AuditModule,
    NotificationsModule,
    AdminModule,
    EntitlementsModule,
    SecurityModule,
    HealthModule,
    AuthModule,
    OrganizationsModule,
    DashboardModule,
    DemoDataModule,
    VehiclesModule,
    DriversModule,
    TripsModule,
    FuelModule,
    MaintenanceModule,
    DocumentsModule,
    ImportsModule,
    AlertsModule,
    GeofencesModule,
    GpsModule,
    QueuesModule,
    ReportsModule,
    AiModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: FleetOsThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenantContextGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenantRateLimitGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
