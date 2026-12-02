import { describe, expect, it } from 'vitest';
import { HealthService } from '../src/health/health.service';

describe('HealthService', () => {
  it('returns ok status and service metadata', () => {
    const service = new HealthService();
    const result = service.getStatus();

    expect(result.status).toBe('ok');
    expect(result.service).toBe('fleetos-api');
    expect(Date.parse(result.timestamp)).not.toBeNaN();
  });
});
