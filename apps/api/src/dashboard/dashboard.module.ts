import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { OperationsInboxService } from './operations-inbox.service';

@Module({
  controllers: [DashboardController],
  providers: [DashboardService, OperationsInboxService],
  exports: [DashboardService, OperationsInboxService],
})
export class DashboardModule {}
