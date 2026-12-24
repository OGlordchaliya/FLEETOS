import { describe, expect, it } from 'vitest';
import { getSecurityConfig } from '../../src/common/config/security.config';
import { EncryptionService, EnvKeyringProvider } from '../../src/common/crypto/encryption.service';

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

  it('supports key-versioned v2 envelopes, zero-downtime v1->v2 rotation, AAD binding, and fail-closed unknown key IDs', () => {
    const keyV1 = Buffer.from('1111111111111111111111111111111111111111111111111111111111111111', 'hex');
    const keyV2 = Buffer.from('2222222222222222222222222222222222222222222222222222222222222222', 'hex');
    const legacySvc = new EncryptionService(keyV1);
    const legacyCipher = legacySvc.encryptSecret('oem-secret-value', 'org-1:SAMSARA');
    expect(legacyCipher.startsWith('v1:')).toBe(true);

    const rotatedSvc = new EncryptionService(
      new EnvKeyringProvider({
        providerName: 'local_env',
        activeKeyId: 'k-2026-12',
        activeKey: keyV2,
        previousKeys: [{ keyId: 'k-2026-01', key: keyV1 }],
      }),
    );

    // Keyring metadata never exposes raw key material
    const desc = rotatedSvc.describeKeyring();
    expect(desc).toEqual({
      provider: 'local_env',
      activeKeyId: 'k-2026-12',
      previousKeyIds: ['k-2026-01'],
      envelopeFormat: 'v2',
    });
    expect(JSON.stringify(desc)).not.toContain('22222222');
    expect(JSON.stringify(desc)).not.toContain('11111111');

    // Backward-compatible decryption of v1 payload using previous keyring entry
    expect(rotatedSvc.decryptSecret(legacyCipher, 'org-1:SAMSARA')).toBe('oem-secret-value');
    expect(rotatedSvc.needsRotation(legacyCipher)).toBe(true);

    // Wrong AAD must still fail closed across rotated keys
    expect(() => rotatedSvc.decryptSecret(legacyCipher, 'org-2:SAMSARA')).toThrow();

    // Rotate legacy v1 payload to v2:<activeKeyId>
    const v2Cipher = rotatedSvc.rotateEncryptedSecret(legacyCipher, 'org-1:SAMSARA');
    expect(v2Cipher.startsWith('v2:k-2026-12:')).toBe(true);
    expect(rotatedSvc.needsRotation(v2Cipher)).toBe(false);
    expect(rotatedSvc.decryptSecret(v2Cipher, 'org-1:SAMSARA')).toBe('oem-secret-value');

    // Unknown key version fails closed
    expect(() =>
      rotatedSvc.decryptSecret(v2Cipher.replace('v2:k-2026-12:', 'v2:k-unknown:'), 'org-1:SAMSARA'),
    ).toThrow(/Unknown encryption key version/);
  });

  it('fails closed when unprovisioned external KMS_PROVIDER is requested and verifies multi-key rotation & corrupt v2 payload rejection', () => {
    const prev = process.env.KMS_PROVIDER;
    const prevKeyId = process.env.KMS_KEY_ID;
    try {
      process.env.KMS_PROVIDER = 'aws_kms';
      delete process.env.KMS_KEY_ID;
      expect(() => getSecurityConfig()).toThrow(/KMS_KEY_ID/);

      process.env.KMS_KEY_ID = 'arn:aws:kms:us-east-1:000000000000:key/test';
      expect(() => getSecurityConfig()).toThrow(/aws_kms/);
    } finally {
      if (prev === undefined) delete process.env.KMS_PROVIDER;
      else process.env.KMS_PROVIDER = prev;
      if (prevKeyId === undefined) delete process.env.KMS_KEY_ID;
      else process.env.KMS_KEY_ID = prevKeyId;
    }

    const k1 = Buffer.from('1111111111111111111111111111111111111111111111111111111111111111', 'hex');
    const k2 = Buffer.from('2222222222222222222222222222222222222222222222222222222222222222', 'hex');
    const k3 = Buffer.from('3333333333333333333333333333333333333333333333333333333333333333', 'hex');
    const svc2 = new EncryptionService(new EnvKeyringProvider({ activeKeyId: 'k2', activeKey: k2, previousKeys: [{ keyId: 'k1', key: k1 }] }));
    const c2 = svc2.encryptSecret('geotab-cred', 'org-1:GEOTAB');

    const svc3 = new EncryptionService(
      new EnvKeyringProvider({
        activeKeyId: 'k3',
        activeKey: k3,
        previousKeys: [{ keyId: 'k2', key: k2 }, { keyId: 'k1', key: k1 }],
      }),
    );
    expect(svc3.needsRotation(c2)).toBe(true);
    const c3 = svc3.rotateEncryptedSecret(c2, 'org-1:GEOTAB');
    expect(c3.startsWith('v2:k3:')).toBe(true);
    expect(svc3.decryptSecret(c3, 'org-1:GEOTAB')).toBe('geotab-cred');

    // Tampered auth tag must fail closed
    const parts = c3.split(':');
    parts[3] = '00'.repeat(16);
    expect(() => svc3.decryptSecret(parts.join(':'), 'org-1:GEOTAB')).toThrow();
  });
});
