import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ReportExportJobsService } from './report-export-jobs.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [DocumentsModule],
  controllers: [ReportsController],
  providers: [ReportsService, ReportExportJobsService],
  exports: [ReportsService, ReportExportJobsService],
})
export class ReportsModule {}
