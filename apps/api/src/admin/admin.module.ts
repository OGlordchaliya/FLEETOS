import { Module } from '@nestjs/common';
import { SuperAdminGuard } from '../security/guards/super-admin.guard';
import { AdminController } from './admin.controller';

@Module({
  controllers: [AdminController],
  providers: [SuperAdminGuard],
})
export class AdminModule {}
