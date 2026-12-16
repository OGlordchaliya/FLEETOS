import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { Public } from '../security/decorators/public.decorator';
import { MetricsService } from './metrics.service';

@ApiTags('Observability')
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  /**
   * Protected Prometheus scrape endpoint requiring METRICS_SCRAPE_TOKEN (constant-time comparison).
   * Fails closed if no scrape token is configured in the environment.
   */
  @Public()
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Expose Prometheus runtime metrics (requires METRICS_SCRAPE_TOKEN)' })
  getMetrics(@Headers('authorization') authHeader: string | undefined): string {
    const expected = process.env.METRICS_SCRAPE_TOKEN?.trim();
    if (!expected || expected.length < 16) {
      throw new ForbiddenException('Metrics endpoint is disabled (METRICS_SCRAPE_TOKEN not configured).');
    }
    const [scheme, token] = (authHeader ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException('Missing metrics Bearer token.');
    }
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(token.trim(), 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid metrics Bearer token.');
    }
    return this.metricsService.renderPrometheusText();
  }
}
