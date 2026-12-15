import {
  GpsIntegrationMode,
  type GpsProviderCatalogView,
  type GpsProviderCredentialFieldSchema,
  type GpsProviderWebhookSpec,
  type HardwareVerificationStatus,
  IngestProtocol,
  type IntegrationConfigView,
  type IntegrationConnectionStatus,
  validateProviderCredentialValues,
} from '@fleetos/shared-types';
import type { BadgeTone } from '@/components/ui/DesignSystem';

export interface ResolvedProviderDescriptor {
  code: string;
  name: string;
  integrationMode: GpsIntegrationMode;
  requiresApproval: boolean;
  isActive: boolean;
  isSimulator: boolean;
  isSupported: boolean;
  unsupportedReason: string | null;
  supportsWebhook: boolean;
  supportsPolling: boolean;
  supportedProtocols: readonly IngestProtocol[];
  hardwareVerificationStatus: HardwareVerificationStatus;
  description: string;
  credentialFields: readonly GpsProviderCredentialFieldSchema[];
  webhookSpec: GpsProviderWebhookSpec | null;
}

interface LegacyProviderFallbackSpec {
  supportsWebhook: boolean;
  supportsPolling: boolean;
  supportedProtocols: readonly IngestProtocol[];
  hardwareVerificationStatus: HardwareVerificationStatus;
  description: string;
  credentialFields: readonly GpsProviderCredentialFieldSchema[];
  webhookSpec: GpsProviderWebhookSpec | null;
}

const IMPLEMENTED_PROVIDER_FALLBACKS: Record<string, LegacyProviderFallbackSpec> = {
  SIMULATOR: {
    supportsWebhook: false,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.SIMULATOR],
    hardwareVerificationStatus: 'VERIFIED',
    description:
      'Development & staging synthetic GPS generator (tags telemetry isSimulated=true; never real production hardware).',
    credentialFields: [],
    webhookSpec: null,
  },
  GENERIC_WEBHOOK: {
    supportsWebhook: true,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.WEBHOOK],
    hardwareVerificationStatus: 'GENERIC_CONTRACT',
    description:
      'Canonical FleetOS signed JSON webhook ingestion using x-fleetos-timestamp + x-fleetos-signature.',
    credentialFields: [
      {
        key: 'webhookSecret',
        label: 'FleetOS Webhook HMAC Secret',
        type: 'secret',
        required: true,
        minLength: 16,
        maxLength: 256,
        placeholder: 'Minimum 16-character shared HMAC secret',
        description:
          'Used to verify x-fleetos-signature = sha256=HMAC-SHA256(secret, `${timestamp}.` + rawBodyBytes).',
        autoComplete: 'new-password',
      },
    ],
    webhookSpec: {
      timestampHeader: 'x-fleetos-timestamp',
      signatureHeader: 'x-fleetos-signature',
      signatureFormat: 'sha256=<64-hex-HMAC-SHA256>',
      signingPayloadSpec: '${rawTimestamp}.<rawBodyBytes>',
      replayNonceHeader: 'x-fleetos-nonce',
      payloadShapeDescription:
        'Single JSON object or array (max 500 items, 256 KB) using deviceId/deviceIdentifier/imei, lat/latitude, lng/lon/longitude, and recordedAt/timestamp.',
    },
  },
  THIRD_PARTY_WEBHOOK: {
    supportsWebhook: true,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.WEBHOOK],
    hardwareVerificationStatus: 'GENERIC_CONTRACT',
    description:
      'Provider-signed telematics gateway webhook adapter using x-webhook-timestamp + x-webhook-signature.',
    credentialFields: [
      {
        key: 'webhookSecret',
        label: 'Third-Party Webhook Signing Secret',
        type: 'secret',
        required: true,
        minLength: 16,
        maxLength: 256,
        placeholder: 'Minimum 16-character vendor signing secret',
        description:
          'Used to verify x-webhook-signature (v1=<hex> or sha256=<hex>) over v1:${timestamp}: + rawBodyBytes.',
        autoComplete: 'new-password',
      },
    ],
    webhookSpec: {
      timestampHeader: 'x-webhook-timestamp',
      signatureHeader: 'x-webhook-signature',
      signatureFormat: 'v1=<64-hex-HMAC-SHA256> or sha256=<64-hex-HMAC-SHA256>',
      signingPayloadSpec: 'v1:${rawTimestamp}:<rawBodyBytes>',
      replayNonceHeader: 'x-webhook-id',
      payloadShapeDescription:
        'JSON array, object, or { events: [...] } / { records: [...] } envelope (max 500 items, 256 KB).',
    },
  },
};

export function resolveProviderDescriptor(
  provider: GpsProviderCatalogView,
): ResolvedProviderDescriptor {
  const code = provider.code.trim().toUpperCase();
  const isSimulator = provider.integrationMode === GpsIntegrationMode.SIMULATOR;

  if (provider.credentialFields !== undefined || provider.isSupported !== undefined) {
    const hardwareVerificationStatus =
      provider.hardwareVerificationStatus ?? 'PENDING_HARDWARE_SPEC';
    const isSupported =
      provider.isSupported ??
      (provider.isActive && hardwareVerificationStatus !== 'PENDING_HARDWARE_SPEC');

    return {
      code,
      name: provider.name,
      integrationMode: provider.integrationMode,
      requiresApproval: provider.requiresApproval,
      isActive: provider.isActive,
      isSimulator,
      isSupported,
      unsupportedReason: isSupported
        ? null
        : (provider.unsupportedReason ??
          `Provider ${code} is not supported in this runtime yet.`),
      supportsWebhook: Boolean(provider.supportsWebhook),
      supportsPolling: Boolean(provider.supportsPolling),
      supportedProtocols: provider.supportedProtocols ?? [],
      hardwareVerificationStatus,
      description: provider.providerDescription ?? provider.name,
      credentialFields: isSupported ? (provider.credentialFields ?? []) : [],
      webhookSpec: isSupported ? (provider.webhookSpec ?? null) : null,
    };
  }

  const fallback = IMPLEMENTED_PROVIDER_FALLBACKS[code];
  if (!fallback || !provider.isActive) {
    return {
      code,
      name: provider.name,
      integrationMode: provider.integrationMode,
      requiresApproval: provider.requiresApproval,
      isActive: provider.isActive,
      isSimulator,
      isSupported: false,
      unsupportedReason:
        provider.unsupportedReason ??
        `Provider ${code} is not implemented or verified for configuration yet.`,
      supportsWebhook: false,
      supportsPolling: false,
      supportedProtocols: provider.supportedProtocols ?? [],
      hardwareVerificationStatus:
        provider.hardwareVerificationStatus ?? 'PENDING_HARDWARE_SPEC',
      description: provider.name,
      credentialFields: [],
      webhookSpec: null,
    };
  }

  return {
    code,
    name: provider.name,
    integrationMode: provider.integrationMode,
    requiresApproval: provider.requiresApproval,
    isActive: provider.isActive,
    isSimulator,
    isSupported: true,
    unsupportedReason: null,
    supportsWebhook: fallback.supportsWebhook,
    supportsPolling: fallback.supportsPolling,
    supportedProtocols: provider.supportedProtocols ?? fallback.supportedProtocols,
    hardwareVerificationStatus:
      provider.hardwareVerificationStatus ?? fallback.hardwareVerificationStatus,
    description: provider.providerDescription ?? fallback.description,
    credentialFields: fallback.credentialFields,
    webhookSpec: fallback.webhookSpec,
  };
}

export interface IntegrationSubmissionValidation {
  valid: boolean;
  name: string;
  credentials: Record<string, string>;
  fieldErrors: Record<string, string>;
  formError: string | null;
}

export function validateIntegrationSubmission(
  descriptor: ResolvedProviderDescriptor | null,
  integrationName: string,
  fieldValues: Record<string, string>,
): IntegrationSubmissionValidation {
  if (!descriptor) {
    return {
      valid: false,
      name: '',
      credentials: {},
      fieldErrors: {},
      formError: 'Select a supported GPS provider before saving.',
    };
  }

  if (!descriptor.isSupported) {
    return {
      valid: false,
      name: '',
      credentials: {},
      fieldErrors: {},
      formError:
        descriptor.unsupportedReason ??
        `Provider ${descriptor.code} is not supported yet and cannot be configured.`,
    };
  }

  const trimmedName = integrationName.trim();
  const fieldErrors: Record<string, string> = {};
  if (trimmedName.length < 2 || trimmedName.length > 120) {
    fieldErrors['name'] = 'Integration name must be between 2 and 120 characters.';
  }

  const rawCredentialInput = descriptor.isSimulator
    ? { mode: 'dev_simulator' }
    : buildCredentialInputForFields(descriptor.credentialFields, fieldValues);

  const credentialCheck = validateProviderCredentialValues(
    descriptor.code,
    descriptor.credentialFields,
    rawCredentialInput,
    { allowLegacySimulatorModeFlag: descriptor.isSimulator },
  );

  Object.assign(fieldErrors, credentialCheck.fieldErrors);
  const firstError = fieldErrors['name'] ?? credentialCheck.message;

  return {
    valid: firstError === null && credentialCheck.valid,
    name: trimmedName,
    credentials: credentialCheck.normalized,
    fieldErrors,
    formError: firstError,
  };
}

export function buildCredentialInputForFields(
  fields: readonly GpsProviderCredentialFieldSchema[],
  fieldValues: Record<string, string>,
): Record<string, string> {
  const input: Record<string, string> = {};
  for (const field of fields) {
    if (typeof fieldValues[field.key] === 'string') {
      input[field.key] = fieldValues[field.key]!;
    }
  }
  return input;
}

export interface ConnectionStatusDisplay {
  status: IntegrationConnectionStatus;
  label: string;
  tone: BadgeTone;
  defaultDetail: string;
}

const CONNECTION_STATUS_MAP: Record<IntegrationConnectionStatus, ConnectionStatusDisplay> = {
  NOT_CONFIGURED: {
    status: 'NOT_CONFIGURED',
    label: 'Not configured',
    tone: 'neutral',
    defaultDetail: 'No organization integration configured for this provider yet.',
  },
  SAVED_UNVERIFIED: {
    status: 'SAVED_UNVERIFIED',
    label: 'Configuration saved',
    tone: 'info',
    defaultDetail:
      'Credentials saved and encrypted; awaiting verified inbound telemetry or verification check.',
  },
  VERIFIED: {
    status: 'VERIFIED',
    label: 'Connection verified',
    tone: 'success',
    defaultDetail: 'Verified telemetry ingestion succeeded under active encrypted credentials.',
  },
  FAILED: {
    status: 'FAILED',
    label: 'Connection failed',
    tone: 'danger',
    defaultDetail:
      'Configuration validation or recent authentication failed. Review credentials and check status.',
  },
  UNSUPPORTED: {
    status: 'UNSUPPORTED',
    label: 'Unsupported provider',
    tone: 'danger',
    defaultDetail:
      'Provider adapter or hardware protocol is not yet implemented and cannot ingest live data.',
  },
  SIMULATOR_DEV: {
    status: 'SIMULATOR_DEV',
    label: 'Development simulator',
    tone: 'warning',
    defaultDetail:
      'Development/testing simulator only (tags telemetry isSimulated=true). Never real production hardware.',
  },
};

export function getConnectionStatusDisplay(
  status?: IntegrationConnectionStatus | null,
): ConnectionStatusDisplay {
  return CONNECTION_STATUS_MAP[status ?? 'NOT_CONFIGURED'];
}

export function resolveConfiguredIntegrationStatus(
  integration: IntegrationConfigView,
  provider?: GpsProviderCatalogView,
): IntegrationConnectionStatus {
  if (integration.connectionStatus) {
    return integration.connectionStatus;
  }
  if (
    provider?.integrationMode === GpsIntegrationMode.SIMULATOR ||
    integration.providerCode.trim().toUpperCase() === 'SIMULATOR'
  ) {
    return 'SIMULATOR_DEV';
  }
  if (provider && resolveProviderDescriptor(provider).isSupported === false) {
    return 'UNSUPPORTED';
  }
  if (integration.status !== 'ACTIVE') {
    return 'FAILED';
  }
  if (integration.lastSyncedAt) {
    return 'VERIFIED';
  }
  return 'SAVED_UNVERIFIED';
}

export function deriveProviderCatalogStatus(
  descriptor: ResolvedProviderDescriptor,
  integrations: readonly IntegrationConfigView[],
): IntegrationConnectionStatus {
  if (!descriptor.isSupported) {
    return 'UNSUPPORTED';
  }
  const matching = integrations.filter(
    (cfg) => cfg.providerCode.trim().toUpperCase() === descriptor.code,
  );
  if (matching.length === 0) {
    return descriptor.isSimulator ? 'SIMULATOR_DEV' : 'NOT_CONFIGURED';
  }
  if (descriptor.isSimulator) {
    return 'SIMULATOR_DEV';
  }
  const statuses = matching.map((cfg) => resolveConfiguredIntegrationStatus(cfg));
  if (statuses.includes('VERIFIED')) return 'VERIFIED';
  if (statuses.includes('SAVED_UNVERIFIED')) return 'SAVED_UNVERIFIED';
  if (statuses.includes('FAILED')) return 'FAILED';
  return 'SAVED_UNVERIFIED';
}
