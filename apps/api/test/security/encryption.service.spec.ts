import { describe, expect, it } from 'vitest';
import { EncryptionService } from '../../src/common/crypto/encryption.service';

describe('EncryptionService', () => {
  const testKey = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex');
  const service = new EncryptionService(testKey);

  it('encrypts and decrypts secrets with matching AAD', () => {
    const encrypted = service.encryptSecret('JBSWY3DPEHPK3PXP', 'user-123');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain('JBSWY3DPEHPK3PXP');

    const decrypted = service.decryptSecret(encrypted, 'user-123');
    expect(decrypted).toBe('JBSWY3DPEHPK3PXP');
  });

  it('rejects decryption when AAD (tenant/user boundary) differs', () => {
    const encrypted = service.encryptSecret('vendor-api-key', 'org-A');
    expect(() => service.decryptSecret(encrypted, 'org-B')).toThrow();
  });

  it('generates and verifies 6-digit TOTP codes', () => {
    const secret = service.generateTotpSecret();
    const now = 1_765_000_000_000;
    const code = service.generateTotpCode(secret, now);

    expect(code).toMatch(/^\d{6}$/);
    expect(service.verifyTotpCode(secret, code, now)).toBe(true);
    expect(service.verifyTotpCode(secret, '000000', now)).toBe(false);
    expect(service.verifyTotpCode(secret, 'invalid', now)).toBe(false);
  });

  it('hashes opaque tokens deterministically using SHA-256', () => {
    const token = service.generateOpaqueToken();
    const hash1 = service.hashOpaqueToken(token);
    const hash2 = service.hashOpaqueToken(token);

    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64);
    expect(hash1).not.toBe(token);
  });
});
