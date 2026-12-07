import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { GeofencesModule } from '../geofences/geofences.module';
import { GpsController } from './gps.controller';
import { GpsService } from './gps.service';
import { SpatialQueryService } from './spatial-query.service';
import { TelemetryProcessorService } from './telemetry-processor.service';
import { TelemetryGateway } from './telemetry.gateway';

@Module({
  imports: [AlertsModule, GeofencesModule],
  controllers: [GpsController],
  providers: [GpsService, SpatialQueryService, TelemetryProcessorService, TelemetryGateway],
  exports: [GpsService, SpatialQueryService, TelemetryProcessorService, TelemetryGateway],
})
export class GpsModule {}
