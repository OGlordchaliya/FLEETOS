import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { GpsModule } from '../gps/gps.module';
import { ReportsModule } from '../reports/reports.module';
import { MaintenanceSweeperWorker } from './maintenance-sweeper.worker';
import { QueuesCoreModule } from './queues-core.module';
import { TelemetryIngestWorker } from './telemetry-ingest.worker';

@Module({
  imports: [QueuesCoreModule, GpsModule, AlertsModule, ReportsModule],
  providers: [TelemetryIngestWorker, MaintenanceSweeperWorker],
  exports: [TelemetryIngestWorker, MaintenanceSweeperWorker],
})
export class QueuesModule {}
