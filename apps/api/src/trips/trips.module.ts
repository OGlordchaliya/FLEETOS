import { Module } from '@nestjs/common';
import { DispatchEligibilityService } from './dispatch-eligibility.service';
import { TripsController } from './trips.controller';
import { TripsService } from './trips.service';

@Module({
  controllers: [TripsController],
  providers: [DispatchEligibilityService, TripsService],
  exports: [DispatchEligibilityService, TripsService],
})
export class TripsModule {}
