import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { getSecurityConfig } from '../config/security.config';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }

  return output;
}

function decodeBase32(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of normalized) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error('Invalid Base32 TOTP secret');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

export interface KeyringDescription {
  provider: string;
  activeKeyId: string;
  previousKeyIds: string[];
  envelopeFormat: 'v1' | 'v2';
}

/**
 * Provider-neutral key management interface supporting versioned AES-256-GCM keys and zero-downtime rotation.
 * Cloud KMS implementations (AWS KMS / GCP KMS / Azure Key Vault) implement this contract once provisioned.
 */
export interface KeyManagementProvider {
  readonly providerName: string;
  readonly activeKeyId: string;
  getActiveKey(): Buffer;
  getKeyById(keyId: string): Buffer | null;
  listDecryptionKeys(): Array<{ keyId: string; key: Buffer }>;
  describe(): KeyringDescription;
}

export class EnvKeyringProvider implements KeyManagementProvider {
  readonly providerName: string;
  readonly activeKeyId: string;
  private readonly activeKey: Buffer;
  private readonly previousKeys: Array<{ keyId: string; key: Buffer }>;

  constructor(options: {
    providerName?: string;
    activeKeyId?: string;
    activeKey: Buffer;
    previousKeys?: Array<{ keyId: string; key: Buffer }>;
  }) {
    if (options.activeKey.length !== 32) {
      throw new Error('AES-256-GCM master key must be exactly 32 bytes');
    }
    this.providerName = options.providerName ?? 'local_env';
    this.activeKeyId = options.activeKeyId?.trim() || 'default';
    this.activeKey = Buffer.from(options.activeKey);
    this.previousKeys = (options.previousKeys ?? []).map((entry) => {
      if (entry.key.length !== 32) {
        throw new Error(`Previous AES-256-GCM key "${entry.keyId}" must be exactly 32 bytes`);
      }
      return { keyId: entry.keyId, key: Buffer.from(entry.key) };
    });
  }

  getActiveKey(): Buffer {
    return this.activeKey;
  }

  getKeyById(keyId: string): Buffer | null {
    if (keyId === this.activeKeyId) return this.activeKey;
    const hit = this.previousKeys.find((entry) => entry.keyId === keyId);
    return hit ? hit.key : null;
  }

  listDecryptionKeys(): Array<{ keyId: string; key: Buffer }> {
    return [{ keyId: this.activeKeyId, key: this.activeKey }, ...this.previousKeys];
  }

  describe(): KeyringDescription {
    return {
      provider: this.providerName,
      activeKeyId: this.activeKeyId,
      previousKeyIds: this.previousKeys.map((entry) => entry.keyId),
      envelopeFormat: this.activeKeyId === 'default' ? 'v1' : 'v2',
    };
  }
}

export const ENCRYPTION_KEY_OVERRIDE = Symbol('ENCRYPTION_KEY_OVERRIDE');

@Injectable()
export class EncryptionService {
  private readonly keyProvider: KeyManagementProvider;

  constructor(
    @Optional() @Inject(ENCRYPTION_KEY_OVERRIDE) keyOverride?: Buffer | KeyManagementProvider,
  ) {
    if (keyOverride && !Buffer.isBuffer(keyOverride)) {
      this.keyProvider = keyOverride;
      return;
    }
    if (Buffer.isBuffer(keyOverride)) {
      this.keyProvider = new EnvKeyringProvider({
        providerName: 'override',
        activeKeyId: 'default',
        activeKey: keyOverride,
      });
      return;
    }
    const cfg = getSecurityConfig();
    this.keyProvider = new EnvKeyringProvider({
      providerName: cfg.kmsProvider,
      activeKeyId: cfg.integrationEncryptionKeyId,
      activeKey: cfg.integrationEncryptionKey,
      previousKeys: cfg.integrationEncryptionPreviousKeys,
    });
  }

  describeKeyring(): KeyringDescription {
    return this.keyProvider.describe();
  }

  /**
   * Returns true when a ciphertext uses legacy v1 or a retired key version and should be rotated to the active key.
   */
  needsRotation(payload: string): boolean {
    const parts = payload.split(':');
    if (parts[0] === 'v1' && parts.length === 4) {
      return this.keyProvider.activeKeyId !== 'default';
    }
    if (parts[0] === 'v2' && parts.length === 5) {
      return parts[1] !== this.keyProvider.activeKeyId;
    }
    return true;
  }

  /**
   * Decrypts with the matching keyring entry and re-encrypts strictly under the active key version.
   */
  rotateEncryptedSecret(payload: string, aad: string): string {
    const plaintext = this.decryptSecret(payload, aad);
    return this.encryptSecret(plaintext, aad);
  }

  private decryptWithKey(
    key: Buffer,
    ivHex: string,
    tagHex: string,
    cipherHex: string,
    aad: string,
  ): string {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  /**
   * Encrypts sensitive data (MFA secrets, provider credentials) using AES-256-GCM with AAD binding.
   * Uses backward-compatible `v1:` when activeKeyId is `default`, or key-versioned `v2:<keyId>:` when configured.
   */
  encryptSecret(plaintext: string, aad: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keyProvider.getActiveKey(), iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    if (this.keyProvider.activeKeyId === 'default') {
      return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
    }
    return `v2:${this.keyProvider.activeKeyId}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  decryptSecret(payload: string, aad: string): string {
    const parts = payload.split(':');
    if (parts[0] === 'v2' && parts.length === 5) {
      const keyId = parts[1] ?? '';
      const key = this.keyProvider.getKeyById(keyId);
      if (!key) {
        throw new Error(`Unknown encryption key version "${keyId}"`);
      }
      return this.decryptWithKey(key, parts[2] ?? '', parts[3] ?? '', parts[4] ?? '', aad);
    }
    if (parts[0] === 'v1' && parts.length === 4) {
      const ivHex = parts[1] ?? '';
      const tagHex = parts[2] ?? '';
      const cipherHex = parts[3] ?? '';
      let lastError: unknown;
      for (const candidate of this.keyProvider.listDecryptionKeys()) {
        try {
          return this.decryptWithKey(candidate.key, ivHex, tagHex, cipherHex, aad);
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError instanceof Error ? lastError : new Error('Failed to decrypt secret payload');
    }
    throw new Error('Unsupported encrypted payload format');
  }

  hashOpaqueToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  generateOpaqueToken(byteLength = 48): string {
    return randomBytes(byteLength).toString('base64url');
  }

  generateTotpSecret(): string {
    return encodeBase32(randomBytes(20));
  }

  buildOtpAuthUri(email: string, issuer: string, secret: string): string {
    const label = encodeURIComponent(`${issuer}:${email}`);
    const issuerParam = encodeURIComponent(issuer);
    return `otpauth://totp/${label}?secret=${secret}&issuer=${issuerParam}&algorithm=SHA1&digits=6&period=30`;
  }

  generateTotpCode(base32Secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
    const key = decodeBase32(base32Secret);
    const counter = Math.floor(timestampMs / 1000 / stepSeconds);
    const counterBuf = Buffer.alloc(8);
    counterBuf.writeBigUInt64BE(BigInt(counter));

    const hmac = createHmac('sha1', key).update(counterBuf).digest();
    const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
    const binary =
      (((hmac[offset] ?? 0) & 0x7f) << 24) |
      (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
      (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
      ((hmac[offset + 3] ?? 0) & 0xff);

    return String(binary % 1_000_000).padStart(6, '0');
  }

  verifyTotpCode(base32Secret: string, code: string, timestampMs = Date.now()): boolean {
    const trimmed = code.trim();
    if (!/^\d{6}$/.test(trimmed)) return false;

    const candidateBuf = Buffer.from(trimmed, 'utf8');
    for (const offsetSteps of [-1, 0, 1]) {
      const expected = this.generateTotpCode(base32Secret, timestampMs + offsetSteps * 30_000);
      const expectedBuf = Buffer.from(expected, 'utf8');
      if (candidateBuf.length === expectedBuf.length && timingSafeEqual(candidateBuf, expectedBuf)) {
        return true;
      }
    }
    return false;
  }
}
