import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { GeofencesModule } from '../geofences/geofences.module';
import { QueuesCoreModule } from '../queues/queues-core.module';
import { GpsController } from './gps.controller';
import { GpsService } from './gps.service';
import { SpatialQueryService } from './spatial-query.service';
import { TcpTelemetryService } from './tcp-telemetry.service';
import { TelemetryProcessorService } from './telemetry-processor.service';
import { TelemetryGateway } from './telemetry.gateway';

@Module({
  imports: [AlertsModule, GeofencesModule, QueuesCoreModule],
  controllers: [GpsController],
  providers: [GpsService, SpatialQueryService, TelemetryProcessorService, TelemetryGateway, TcpTelemetryService],
  exports: [GpsService, SpatialQueryService, TelemetryProcessorService, TelemetryGateway, TcpTelemetryService],
})
export class GpsModule {}
