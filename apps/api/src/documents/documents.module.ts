import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { ObjectStorageService } from './object-storage.service';
import { VirusScannerService } from './virus-scanner.interface';

@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, ObjectStorageService, VirusScannerService],
  exports: [DocumentsService, ObjectStorageService, VirusScannerService],
})
export class DocumentsModule {}
