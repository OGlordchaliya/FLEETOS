import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../security/decorators/public.decorator';
import { HealthService, HealthStatus, ReadinessStatus } from './health.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Check API liveness and runtime metadata' })
  getHealth(): HealthStatus {
    return this.healthService.getStatus();
  }

  @Public()
  @Get('live')
  @ApiOperation({ summary: 'Kubernetes/container liveness probe (process alive, independent of external deps)' })
  getLiveness(): HealthStatus {
    return this.healthService.getStatus();
  }

  @Public()
  @Get('ready')
  @ApiOperation({ summary: 'Check database, Redis, worker, and optional S3/MinIO readiness for production probes' })
  async getReadiness(): Promise<ReadinessStatus> {
    const readiness = await this.healthService.getReadiness();
    if (readiness.status !== 'ready') {
      throw new ServiceUnavailableException(readiness);
    }
    return readiness;
  }
}
