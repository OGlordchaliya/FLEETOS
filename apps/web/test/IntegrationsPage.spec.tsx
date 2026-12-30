import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeviceConnectionStatus,
  FuelType,
  GpsIntegrationMode,
  HardwareOwnershipMode,
  IngestProtocol,
  PermissionCode,
  type GpsDeviceView,
  type GpsProviderCatalogView,
  type IntegrationConfigView,
  type IntegrationVerificationResult,
  type VehicleView,
  VehicleStatus,
} from '@fleetos/shared-types';
import IntegrationsPage from '../src/app/integrations/page';

const testHarness = vi.hoisted(() => ({
  apiCall: vi.fn(),
  hasPermission: vi.fn(),
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: {
      accessToken: 'jwt-test-token',
      activeOrganization: { id: '11111111-1111-4111-8111-111111111111', name: 'Org One' },
    },
    loading: false,
    hasPermission: testHarness.hasPermission,
    apiCall: testHarness.apiCall,
  }),
}));

const PROVIDERS_FIXTURE: GpsProviderCatalogView[] = [
  {
    id: 'prov-gen',
    code: 'GENERIC_WEBHOOK',
    name: 'Authorized Third-Party Telematics Webhook (HMAC-SHA256)',
    integrationMode: GpsIntegrationMode.GENERIC_WEBHOOK,
    requiresApproval: false,
    isActive: true,
    isSupported: true,
    unsupportedReason: null,
    supportsWebhook: true,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.WEBHOOK],
    hardwareVerificationStatus: 'GENERIC_CONTRACT',
    providerDescription: 'Canonical FleetOS webhook adapter.',
    credentialFields: [
      {
        key: 'webhookSecret',
        label: 'FleetOS Webhook HMAC Secret',
        type: 'secret',
        required: true,
        minLength: 16,
        maxLength: 256,
        placeholder: 'Minimum 16-character shared HMAC secret',
        autoComplete: 'new-password',
      },
    ],
    webhookSpec: {
      timestampHeader: 'x-fleetos-timestamp',
      signatureHeader: 'x-fleetos-signature',
      signatureFormat: 'sha256=<64-hex-HMAC-SHA256>',
      signingPayloadSpec: '${rawTimestamp}.<rawBodyBytes>',
      replayNonceHeader: 'x-fleetos-nonce',
      payloadShapeDescription: 'Single JSON object or array.',
    },
  },
  {
    id: 'prov-sim',
    code: 'SIMULATOR',
    name: 'FleetOS Development GPS Simulator',
    integrationMode: GpsIntegrationMode.SIMULATOR,
    requiresApproval: false,
    isActive: true,
    isSupported: true,
    unsupportedReason: null,
    supportsWebhook: false,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.SIMULATOR],
    hardwareVerificationStatus: 'VERIFIED',
    providerDescription: 'Development & staging synthetic GPS generator.',
    credentialFields: [],
    webhookSpec: null,
  },
  {
    id: 'prov-3p',
    code: 'THIRD_PARTY_WEBHOOK',
    name: 'Provider-Signed Webhook Adapter (x-webhook-signature + timestamp)',
    integrationMode: GpsIntegrationMode.THIRD_PARTY_HARDWARE,
    requiresApproval: false,
    isActive: true,
    isSupported: true,
    unsupportedReason: null,
    supportsWebhook: true,
    supportsPolling: false,
    supportedProtocols: [IngestProtocol.WEBHOOK],
    hardwareVerificationStatus: 'GENERIC_CONTRACT',
    providerDescription: 'Vendor-signed webhook adapter.',
    credentialFields: [
      {
        key: 'webhookSecret',
        label: 'Third-Party Webhook Signing Secret',
        type: 'secret',
        required: true,
        minLength: 16,
        maxLength: 256,
        placeholder: 'Minimum 16-character vendor signing secret',
        autoComplete: 'new-password',
      },
    ],
    webhookSpec: {
      timestampHeader: 'x-webhook-timestamp',
      signatureHeader: 'x-webhook-signature',
      signatureFormat: 'v1=<64-hex-HMAC-SHA256>',
      signingPayloadSpec: 'v1:${rawTimestamp}:<rawBodyBytes>',
      replayNonceHeader: 'x-webhook-id',
      payloadShapeDescription: 'Events/records envelope.',
    },
  },
  {
    id: 'prov-oem-pending',
    code: 'SAMSARA',
    name: 'Samsara Telematics (Stage 2 Pending)',
    integrationMode: GpsIntegrationMode.OEM_TELEMATICS,
    requiresApproval: true,
    isActive: true,
    isSupported: false,
    unsupportedReason: 'SAMSARA adapter requires verified vendor API specs and Stage 2 approval.',
    supportsWebhook: false,
    supportsPolling: false,
    supportedProtocols: [],
    hardwareVerificationStatus: 'PENDING_HARDWARE_SPEC',
    credentialFields: [],
    webhookSpec: null,
  },
];

describe('D-08 Provider-Driven GPS Integration Onboarding UI', () => {
  let currentIntegrations: IntegrationConfigView[];
  let currentDevices: GpsDeviceView[];
  let storageSetItemSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    storageSetItemSpy =
      typeof Storage !== 'undefined' ? vi.spyOn(Storage.prototype, 'setItem') : null;
    currentIntegrations = [];
    currentDevices = [];

    testHarness.hasPermission.mockImplementation((perm: PermissionCode) =>
      perm === PermissionCode.INTEGRATIONS_MANAGE || perm === PermissionCode.INTEGRATIONS_READ,
    );

    testHarness.apiCall.mockImplementation(
      async (path: string, options?: { method?: string; body?: unknown }) => {
        if (path === '/gps/providers') return PROVIDERS_FIXTURE;
        if (path === '/gps/integrations' && (!options?.method || options.method === 'GET')) {
          return currentIntegrations;
        }
        if (path === '/gps/devices') return currentDevices;
        if (path === '/vehicles') return [] satisfies VehicleView[];

        if (path === '/gps/integrations' && options?.method === 'POST') {
          const payload = options.body as {
            providerCode: string;
            name: string;
            ownershipMode: HardwareOwnershipMode;
          };
          const isSim = payload.providerCode === 'SIMULATOR';
          const created: IntegrationConfigView = {
            id: `cfg-${currentIntegrations.length + 1}`,
            organizationId: '11111111-1111-4111-8111-111111111111',
            providerCode: payload.providerCode,
            providerName: payload.providerCode,
            name: payload.name,
            ownershipMode: payload.ownershipMode,
            status: 'ACTIVE',
            lastSyncedAt: null,
            createdAt: '2026-12-11T10:00:00.000Z',
            connectionStatus: isSim ? 'SIMULATOR_DEV' : 'SAVED_UNVERIFIED',
            connectionStatusDetail: isSim
              ? 'Development simulator configured (simulated telemetry only — not a live hardware connection).'
              : 'Credentials saved with AES-256-GCM encryption; awaiting first signed webhook request.',
            webhookIngestPath: isSim ? null : `/api/v1/gps/webhooks/cfg-${currentIntegrations.length + 1}`,
          };
          currentIntegrations = [created, ...currentIntegrations];
          return created;
        }

        throw new Error(`Unexpected API call in fixture: ${options?.method ?? 'GET'} ${path}`);
      },
    );
  });

  afterEach(() => {
    storageSetItemSpy?.mockRestore();
    storageSetItemSpy = null;
    cleanup();
    vi.clearAllMocks();
  });

  it('supports GENERIC_WEBHOOK secret masking, submits normalized secret, clears state, and marks SAVED_UNVERIFIED rather than verified', async () => {
    render(<IntegrationsPage />);
    await screen.findByText('Step 1: Configure GPS Provider Integration');

    const secretInput = screen.getByLabelText(/FleetOS Webhook HMAC Secret/i) as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    expect(secretInput.autocomplete).toBe('new-password');

    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'Mumbai Primary Webhook' },
    });
    fireEvent.change(secretInput, {
      target: { value: '   fleetos-generic-secret-2026   ' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));

    await waitFor(() => {
      const postCall = testHarness.apiCall.mock.calls.find(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      expect(postCall?.[1]).toEqual({
        method: 'POST',
        body: {
          providerCode: 'GENERIC_WEBHOOK',
          name: 'Mumbai Primary Webhook',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { webhookSecret: 'fleetos-generic-secret-2026' },
        },
      });
    });

    await screen.findByText(/Status: Configuration saved — awaiting verified inbound webhook delivery/i);
    expect(screen.queryByText('Connection verified')).toBeNull();
    expect((screen.getByLabelText(/FleetOS Webhook HMAC Secret/i) as HTMLInputElement).value).toBe('');
    expect(storageSetItemSpy?.mock.calls ?? []).toEqual([]);
  });

  it('configures THIRD_PARTY_WEBHOOK with its own webhookSecret and contract headers rather than { mode: dev_simulator }', async () => {
    render(<IntegrationsPage />);
    await screen.findByLabelText(/GPS Provider/i);

    fireEvent.change(screen.getByLabelText(/GPS Provider/i), {
      target: { value: 'THIRD_PARTY_WEBHOOK' },
    });

    const thirdPartySecret = screen.getByLabelText(
      /Third-Party Webhook Signing Secret/i,
    ) as HTMLInputElement;
    expect(thirdPartySecret.type).toBe('password');
    expect(screen.getByText('Webhook Signing Contract (THIRD_PARTY_WEBHOOK)')).toBeTruthy();
    expect(screen.getAllByText(/x-webhook-signature/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/x-webhook-timestamp/i).length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'External Vendor Feed' },
    });
    fireEvent.change(thirdPartySecret, {
      target: { value: 'vendor-third-party-secret-999' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));

    await waitFor(() => {
      const postCall = testHarness.apiCall.mock.calls.find(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      );
      expect(postCall?.[1]).toEqual({
        method: 'POST',
        body: {
          providerCode: 'THIRD_PARTY_WEBHOOK',
          name: 'External Vendor Feed',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { webhookSecret: 'vendor-third-party-secret-999' },
        },
      });
    });
  });

  it('rejects short/missing THIRD_PARTY_WEBHOOK secrets client-side, wipes secrets when switching providers, and supports SIMULATOR without webhook fields', async () => {
    render(<IntegrationsPage />);
    await screen.findByLabelText(/GPS Provider/i);

    // Missing (blank) secret on GENERIC_WEBHOOK must block submission cleanly before API call
    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'Missing Secret Check' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('webhookSecret');
    });
    expect(
      testHarness.apiCall.mock.calls.some(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      ),
    ).toBe(false);

    // Type a short secret on GENERIC_WEBHOOK then switch to THIRD_PARTY_WEBHOOK -> secret must clear!
    fireEvent.change(screen.getByLabelText(/FleetOS Webhook HMAC Secret/i), {
      target: { value: 'temporary-typed-secret' },
    });
    fireEvent.change(screen.getByLabelText(/GPS Provider/i), {
      target: { value: 'THIRD_PARTY_WEBHOOK' },
    });

    const resetInput = screen.getByLabelText(
      /Third-Party Webhook Signing Secret/i,
    ) as HTMLInputElement;
    expect(resetInput.value).toBe('');

    // Missing (blank) secret on THIRD_PARTY_WEBHOOK must also block POST cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('THIRD_PARTY_WEBHOOK');
    });
    expect(
      testHarness.apiCall.mock.calls.some(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      ),
    ).toBe(false);

    // Submit with invalid (< 16 char) webhook secret -> must block POST and show validation feedback
    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'Vendor Bad Secret' },
    });
    fireEvent.change(resetInput, { target: { value: 'too-short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'THIRD_PARTY_WEBHOOK requires a webhookSecret string of at least 16 characters.',
      );
    });
    expect(
      screen.getAllByText(/THIRD_PARTY_WEBHOOK requires a webhookSecret string of at least 16 characters/i)
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      testHarness.apiCall.mock.calls.some(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      ),
    ).toBe(false);

    // Switch to SIMULATOR -> shows explicit dev-only notice, no secret inputs, submits { mode: 'dev_simulator' }
    fireEvent.change(screen.getByLabelText(/GPS Provider/i), {
      target: { value: 'SIMULATOR' },
    });
    expect(screen.getByText(/Development Simulator Mode Only/i)).toBeTruthy();
    expect(screen.queryByLabelText(/Webhook/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save Development Simulator' }));

    await waitFor(() => {
      const postCall = testHarness.apiCall.mock.calls.find(
        ([p, opts]) => p === '/gps/integrations' && (opts as { method?: string })?.method === 'POST',
      );
      expect(postCall?.[1]).toEqual({
        method: 'POST',
        body: {
          providerCode: 'SIMULATOR',
          name: 'Vendor Bad Secret',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { mode: 'dev_simulator' },
        },
      });
    });

    await screen.findByText(/Saved "Vendor Bad Secret" as Development Simulator/i);
  });

  it('marks unsupported OEM providers & planned protocols explicitly and surfaces Check Status verification + rotation states', async () => {
    currentIntegrations = [
      {
        id: 'cfg-existing-1',
        organizationId: '11111111-1111-4111-8111-111111111111',
        providerCode: 'THIRD_PARTY_WEBHOOK',
        providerName: 'Third Party Webhook',
        name: 'Configured Partner Gateway',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        status: 'ACTIVE',
        lastSyncedAt: null,
        createdAt: '2026-12-11T09:00:00.000Z',
        connectionStatus: 'SAVED_UNVERIFIED',
        connectionStatusDetail: 'Awaiting first signed webhook request.',
        webhookIngestPath: '/api/v1/gps/webhooks/cfg-existing-1',
      },
    ];

    testHarness.apiCall.mockImplementation(
      async (path: string, options?: { method?: string; body?: unknown }) => {
        if (path === '/gps/providers') return PROVIDERS_FIXTURE;
        if (path === '/gps/integrations' && (!options?.method || options.method === 'GET')) {
          return currentIntegrations;
        }
        if (path === '/gps/devices') return [] satisfies GpsDeviceView[];
        if (path === '/vehicles') return [] satisfies VehicleView[];
        if (path === '/gps/integrations/cfg-existing-1/verify' && options?.method === 'POST') {
          currentIntegrations = [
            {
              ...currentIntegrations[0]!,
              lastSyncedAt: '2026-12-11T10:15:00.000Z',
              connectionStatus: 'VERIFIED',
              connectionStatusDetail: 'Signed telemetry verified and synced at 2026-12-11T10:15:00.000Z.',
            },
          ];
          return {
            integrationId: 'cfg-existing-1',
            providerCode: 'THIRD_PARTY_WEBHOOK',
            connectionStatus: 'VERIFIED',
            verified: true,
            checkedAt: '2026-12-11T10:15:01.000Z',
            detail: 'Signed telemetry verified and synced at 2026-12-11T10:15:00.000Z.',
          } satisfies IntegrationVerificationResult;
        }
        if (path === '/gps/integrations/cfg-existing-1/credentials' && options?.method === 'PATCH') {
          currentIntegrations = [
            {
              ...currentIntegrations[0]!,
              connectionStatus: 'SAVED_UNVERIFIED',
              connectionStatusDetail: 'Updated credentials saved; awaiting signed delivery under rotated secret.',
            },
          ];
          return currentIntegrations[0]!;
        }
        throw new Error(`Unexpected request: ${options?.method ?? 'GET'} ${path}`);
      },
    );

    render(<IntegrationsPage />);
    await screen.findByText('Configured Partner Gateway');

    // Planned unimplemented protocols are explicitly surfaced as Unsupported
    expect(screen.getByText('TCP_GATEWAY')).toBeTruthy();
    expect(screen.getByText('MQTT_GATEWAY')).toBeTruthy();

    // Selecting unsupported SAMSARA provider blocks form submission clearly
    fireEvent.change(screen.getByLabelText(/GPS Provider/i), {
      target: { value: 'SAMSARA' },
    });
    await screen.findByText(/SAMSARA adapter requires verified vendor API specs and Stage 2 approval/i);
    const submitBtn = screen.getByRole('button', { name: 'Save Integration' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Explicit Check Status reflects real backend verification response
    fireEvent.click(screen.getByRole('button', { name: 'Check Status' }));
    await waitFor(() => {
      const statusBanner = screen.getByRole('status');
      expect(statusBanner.textContent).toContain('Signed telemetry verified and synced');
    });
    expect(screen.getAllByText('Connection verified').length).toBeGreaterThanOrEqual(1);

    // Rotate credentials clears verified badge back to Configuration saved cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Rotate Credentials' }));
    const rotateInput = screen.getByLabelText(/New Third-Party Webhook Signing Secret/i) as HTMLInputElement;
    expect(rotateInput.type).toBe('password');
    fireEvent.change(rotateInput, {
      target: { value: 'rotated-partner-secret-2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Rotated Credentials' }));

    await screen.findByText(/Rotated encrypted credentials for "Configured Partner Gateway"/i);
  });

  it('surfaces Connection failed status when backend verification fails and handles Show/Hide toggle cleanly', async () => {
    currentIntegrations = [
      {
        id: 'cfg-failed-1',
        organizationId: '11111111-1111-4111-8111-111111111111',
        providerCode: 'GENERIC_WEBHOOK',
        providerName: 'Generic Webhook',
        name: 'Failing Gateway',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        status: 'ACTIVE',
        lastSyncedAt: null,
        createdAt: '2026-12-11T08:00:00.000Z',
        connectionStatus: 'FAILED',
        connectionStatusDetail: 'Latest inbound webhook verification failed: Invalid webhook HMAC signature.',
        webhookIngestPath: '/api/v1/gps/webhooks/cfg-failed-1',
      },
    ];

    render(<IntegrationsPage />);
    await screen.findByText('Failing Gateway');
    expect(screen.getAllByText('Connection failed').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Invalid webhook HMAC signature/i)).toBeTruthy();

    const secretInput = screen.getByLabelText(/FleetOS Webhook HMAC Secret/i) as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show secret' }));
    expect(secretInput.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide secret' }));
    expect(secretInput.type).toBe('password');
  });

  it('handles failed POST submission from backend without fabricating verification or leaking secrets', async () => {
    const { ApiClientError } = await import('../src/lib/api-client');
    testHarness.apiCall.mockImplementation(
      async (path: string, options?: { method?: string }) => {
        if (path === '/gps/providers') return PROVIDERS_FIXTURE;
        if (path === '/gps/integrations' && options?.method === 'POST') {
          throw new ApiClientError(400, {
            code: 'BAD_REQUEST',
            message: 'Simulated backend credential policy error.',
            timestamp: '2026-12-11T10:30:00.000Z',
          });
        }
        if (path === '/gps/integrations') return [];
        if (path === '/gps/devices') return [];
        if (path === '/vehicles') return [];
        throw new Error(`Unexpected call: ${path}`);
      },
    );

    render(<IntegrationsPage />);
    await screen.findByLabelText(/FleetOS Webhook HMAC Secret/i);

    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'Failing Submit Config' },
    });
    fireEvent.change(screen.getByLabelText(/FleetOS Webhook HMAC Secret/i), {
      target: { value: 'valid-length-webhook-secret-99' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'Simulated backend credential policy error.',
      );
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(storageSetItemSpy?.mock.calls ?? []).toEqual([]);
  });

  it('validates GEOTAB password/sessionId rule, displays polling notice, and wires Sync Devices & Sync Telemetry', async () => {
    const geotabProvider: GpsProviderCatalogView = {
      id: 'prov-geotab',
      code: 'GEOTAB',
      name: 'MyGeotab JSON-RPC API',
      integrationMode: GpsIntegrationMode.OEM_TELEMATICS,
      requiresApproval: true,
      isActive: true,
      isSupported: true,
      unsupportedReason: null,
      supportsWebhook: false,
      supportsPolling: true,
      supportedProtocols: [IngestProtocol.HTTP_POLL],
      hardwareVerificationStatus: 'IMPLEMENTED_UNVERIFIED_LIVE',
      providerDescription: 'MyGeotab JSON-RPC polling integration.',
      credentialFields: [
        { key: 'database', label: 'MyGeotab Database', type: 'text', required: true, minLength: 1 },
        { key: 'userName', label: 'MyGeotab Username', type: 'text', required: true, minLength: 3 },
        { key: 'password', label: 'MyGeotab Password', type: 'secret', required: false, minLength: 4 },
        { key: 'sessionId', label: 'Existing Session ID', type: 'secret', required: false, minLength: 8 },
        { key: 'server', label: 'MyGeotab Server URL', type: 'url', required: false },
      ],
      webhookSpec: null,
    };

    const providersWithGeotab = [geotabProvider, ...PROVIDERS_FIXTURE];
    currentIntegrations = [];

    testHarness.apiCall.mockImplementation(
      async (path: string, options?: { method?: string; body?: unknown }) => {
        if (path === '/gps/providers') return providersWithGeotab;
        if (path === '/gps/integrations' && (!options?.method || options.method === 'GET')) {
          return currentIntegrations;
        }
        if (path === '/gps/devices') return [] satisfies GpsDeviceView[];
        if (path === '/vehicles') return [] satisfies VehicleView[];
        if (path === '/gps/integrations' && options?.method === 'POST') {
          const payload = options.body as {
            providerCode: string;
            name: string;
            ownershipMode: HardwareOwnershipMode;
          };
          const created: IntegrationConfigView = {
            id: 'cfg-geotab-ui-1',
            organizationId: '11111111-1111-4111-8111-111111111111',
            providerCode: payload.providerCode,
            providerName: geotabProvider.name,
            name: payload.name,
            ownershipMode: payload.ownershipMode,
            status: 'ACTIVE',
            lastSyncedAt: null,
            createdAt: '2026-12-27T10:00:00.000Z',
            connectionStatus: 'SAVED_UNVERIFIED',
            connectionStatusDetail: 'Run verify/sync against a live account.',
            supportsWebhook: false,
            supportsPolling: true,
          };
          currentIntegrations = [created];
          return created;
        }
        if (path === '/gps/integrations/cfg-geotab-ui-1/sync-devices' && options?.method === 'POST') {
          return {
            integrationId: 'cfg-geotab-ui-1',
            providerCode: 'GEOTAB',
            discovered: 3,
            created: 2,
            updated: 1,
            skippedExisting: 0,
          };
        }
        if (path === '/gps/integrations/cfg-geotab-ui-1/sync' && options?.method === 'POST') {
          return {
            integrationId: 'cfg-geotab-ui-1',
            providerCode: 'GEOTAB',
            accepted: 5,
            duplicates: 0,
            rejected: 0,
            pagesFetched: 1,
            lastSyncedAt: '2026-12-27T10:02:00.000Z',
            cursorUpdated: true,
          };
        }
        throw new Error(`Unexpected call: ${options?.method ?? 'GET'} ${path}`);
      },
    );

    render(<IntegrationsPage />);
    await screen.findByLabelText(/MyGeotab Database/i);

    fireEvent.change(screen.getByLabelText(/Integration Name/i), {
      target: { value: 'Geotab Fleet Polling' },
    });
    fireEvent.change(screen.getByLabelText(/MyGeotab Database/i), {
      target: { value: 'acme_db' },
    });
    fireEvent.change(screen.getByLabelText(/MyGeotab Username/i), {
      target: { value: 'sync@acme.test' },
    });

    // Missing both password and sessionId must block locally
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'GEOTAB credentials require either a password or an active sessionId.',
      );
    });

    // Provide password and submit -> polling creation notice (must NOT mention inbound webhook)
    fireEvent.change(screen.getByLabelText(/MyGeotab Password/i), {
      target: { value: 'GeotabSecretPass#2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Integration' }));

    await waitFor(() => {
      const statusText = screen.getByRole('status').textContent ?? '';
      expect(statusText).toContain('Sync Devices / Sync Telemetry');
      expect(statusText).not.toContain('awaiting verified inbound webhook delivery');
    });

    // Sync Devices & Sync Telemetry buttons appear and call backend endpoints cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Sync Devices' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'discovered=3, created=2, updated=1, skipped=0',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sync Telemetry' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'accepted=5, duplicates=0, rejected=0, pages=1',
      );
    });

    // Rotate Credentials shows URL input type and Show secret / Hide secret toggle
    fireEvent.click(screen.getByRole('button', { name: 'Rotate Credentials' }));
    const serverInput = screen.getByLabelText(/New MyGeotab Server URL/i) as HTMLInputElement;
    expect(serverInput.type).toBe('url');
    expect(screen.getAllByText('Show secret').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Pending Live Sandbox')).toBeTruthy();
    expect(screen.getByText('Pending Hardware')).toBeTruthy();
    expect(screen.getByLabelText(/IMEI or Serial/i)).toBeTruthy();
    expect(screen.getByLabelText(/Hardware Model/i)).toBeTruthy();
    expect(screen.getByLabelText(/Pair to Vehicle/i)).toBeTruthy();
  });

  it('validates Step 2 device inputs before API submission and enforces button disable states during device actions', async () => {
    const vehiclesFixture: VehicleView[] = [
      {
        id: 'veh-ui-1',
        organizationId: '11111111-1111-4111-8111-111111111111',
        registrationNumber: 'MH-12-UI-99',
        name: 'RouteRunner 99',
        vehicleType: 'TRUCK',
        manufacturer: 'Tata',
        model: 'Prima',
        year: 2024,
        fuelType: FuelType.DIESEL,
        odometerKm: 12000,
        status: VehicleStatus.ACTIVE,
        insuranceExpiry: null,
        registrationExpiry: null,
        fitnessExpiry: null,
        permitExpiry: null,
        pollutionExpiry: null,
        assignedDriverId: null,
        assignedDriverName: null,
        createdAt: '2026-12-27T08:00:00.000Z',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
    ];
    let devicesState: GpsDeviceView[] = [
      {
        id: 'dev-unpaired-sim',
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-sim-1',
        deviceIdentifier: 'SIM-UNPAIRED-1',
        imeiOrSerial: null,
        vehicleId: null,
        isSimulated: true,
        connectionStatus: DeviceConnectionStatus.UNCONFIGURED,
        lastTelemetryAt: null,
        hardwareModel: 'SimV1',
      },
      {
        id: 'dev-paired-sim',
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-sim-1',
        deviceIdentifier: 'SIM-PAIRED-2',
        imeiOrSerial: null,
        vehicleId: 'veh-ui-1',
        isSimulated: true,
        connectionStatus: DeviceConnectionStatus.ONLINE,
        lastTelemetryAt: '2026-12-27T10:00:00.000Z',
        hardwareModel: 'SimV1',
      },
    ];
    let releaseDeferred!: () => void;

    testHarness.apiCall.mockImplementation(
      async (path: string, options?: { method?: string; body?: unknown }) => {
        if (path === '/gps/providers') return PROVIDERS_FIXTURE;
        if (path === '/gps/integrations' && (!options?.method || options.method === 'GET')) {
          return [
            {
              id: 'cfg-sim-1',
              organizationId: '11111111-1111-4111-8111-111111111111',
              providerCode: 'SIMULATOR',
              providerName: 'FleetOS Simulator',
              name: 'Local Simulator',
              ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
              status: 'ACTIVE',
              lastSyncedAt: null,
              createdAt: '2026-12-27T09:00:00.000Z',
            },
          ];
        }
        if (path === '/gps/devices') return devicesState;
        if (path === '/vehicles') return vehiclesFixture;
        if (path === '/gps/devices/dev-unpaired-sim/pair' && options?.method === 'POST') {
          await new Promise<void>((res) => {
            releaseDeferred = res;
          });
          devicesState = devicesState.map((d) =>
            d.id === 'dev-unpaired-sim' ? { ...d, vehicleId: 'veh-ui-1' } : d,
          );
          return { paired: true };
        }
        if (path === '/gps/simulator/tick' && options?.method === 'POST') {
          await new Promise<void>((res) => {
            releaseDeferred = res;
          });
          return { accepted: 1 };
        }
        throw new Error(`Unexpected request: ${options?.method ?? 'GET'} ${path}`);
      },
    );

    render(<IntegrationsPage />);
    await screen.findByText('SIM-UNPAIRED-1');

    // Unselected integration config blocks Step 2 before API POST
    fireEvent.click(screen.getByRole('button', { name: 'Register Device' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'Select an existing GPS integration configuration before registering a device.',
      );
    });

    // Blank / whitespace deviceIdentifier blocked before API POST once integration is selected
    fireEvent.change(screen.getByLabelText(/Integration Config/i), {
      target: { value: 'cfg-sim-1' },
    });
    fireEvent.change(screen.getByLabelText(/Device Identifier/i), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Register Device' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('valid GPS device identifier');
    });
    expect(
      testHarness.apiCall.mock.calls.some(
        ([p, opts]) => p === '/gps/devices' && (opts as { method?: string })?.method === 'POST',
      ),
    ).toBe(false);

    // Pair button disables during in-flight pair call
    fireEvent.change(screen.getByLabelText('Pair vehicle for SIM-UNPAIRED-1'), {
      target: { value: 'veh-ui-1' },
    });
    const pairBtn = screen.getByRole('button', { name: 'Pair' }) as HTMLButtonElement;
    fireEvent.click(pairBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pairing...' }).hasAttribute('disabled')).toBe(true);
    });
    releaseDeferred();
    await screen.findByText('GPS device paired to vehicle cleanly.');

    // Send Sim Tick disables during in-flight tick call
    const tickButtons = screen.getAllByRole('button', { name: 'Send Sim Tick' });
    fireEvent.click(tickButtons[0]!);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sending...' }).hasAttribute('disabled')).toBe(true);
    });
    releaseDeferred();
    await screen.findByText(/Simulated GPS tick ingested/i);
  });
});
