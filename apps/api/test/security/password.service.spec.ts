import { describe, expect, it } from 'vitest';
import { PasswordService } from '../../src/auth/password.service';

describe('PasswordService', () => {
  const passwordService = new PasswordService();

  it('hashes passwords using Argon2id and verifies correctly', async () => {
    const hash = await passwordService.hash('FleetOS!Strong2026');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('FleetOS!Strong2026');

    expect(await passwordService.verify(hash, 'FleetOS!Strong2026')).toBe(true);
    expect(await passwordService.verify(hash, 'WrongPassword123!')).toBe(false);
  });
});
