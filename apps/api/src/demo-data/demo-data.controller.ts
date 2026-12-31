import { Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  type CleanupDemoDataResult,
  type DemoDataStatusView,
  PermissionCode,
  type ProvisionDemoDataResult,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { DemoDataService } from './demo-data.service';

@ApiTags('Demonstration Data')
@ApiBearerAuth()
@Controller('demo-data')
export class DemoDataController {
  constructor(private readonly demoDataService: DemoDataService) {}

  @Get('status')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Inspect isolated demonstration vs production dataset status in current organization' })
  async getStatus(@CurrentAuth() auth: AuthContext): Promise<DemoDataStatusView> {
    return this.demoDataService.getStatus(auth);
  }

  @Post('provision')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PermissionCode.ORG_MANAGE)
  @ApiOperation({ summary: 'Provision isolated synthetic demonstration dataset (DataOrigin=DEMONSTRATION)' })
  async provision(@CurrentAuth() auth: AuthContext): Promise<ProvisionDemoDataResult> {
    return this.demoDataService.provisionDemoData(auth);
  }

  @Delete()
  @RequirePermissions(PermissionCode.ORG_MANAGE)
  @ApiOperation({ summary: 'Safely delete ONLY demonstration records without modifying production customer data' })
  async cleanup(@CurrentAuth() auth: AuthContext): Promise<CleanupDemoDataResult> {
    return this.demoDataService.cleanupDemoData(auth);
  }
}
