'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  HardwareOwnershipMode,
  PermissionCode,
  validateProviderCredentialValues,
  type GpsDeviceSyncResultView,
  type GpsDeviceView,
  type GpsProviderCatalogView,
  type GpsProviderSyncResultView,
  type IntegrationConfigView,
  type IntegrationVerificationResult,
  type VehicleView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  InfoBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import {
  buildCredentialInputForFields,
  deriveProviderCatalogStatus,
  getConnectionStatusDisplay,
  resolveConfiguredIntegrationStatus,
  resolveProviderDescriptor,
  validateIntegrationSubmission,
} from '@/lib/gps-onboarding';

const PLANNED_UNSUPPORTED_PROTOCOLS: ReadonlyArray<{
  protocol: string;
  label: string;
  tone: 'warning' | 'danger';
  note: string;
}> = [
  {
    protocol: 'HTTP_POLL',
    label: 'Pending Live Sandbox',
    tone: 'warning',
    note: 'Samsara (D-04) & MyGeotab (D-05) polling adapters implemented in runtime; live vendor sandboxes remain BLOCKED.',
  },
  {
    protocol: 'TCP_GATEWAY',
    label: 'Pending Hardware',
    tone: 'warning',
    note: 'Teltonika Codec 8/8E receiver wired off-by-default (TCP_INGEST_ENABLED=false); physical device verification (D-06) remains BLOCKED.',
  },
  {
    protocol: 'UDP_GATEWAY',
    label: 'Unsupported',
    tone: 'danger',
    note: 'Direct hardware UDP datagram ingress (D-06) is not implemented and awaits verified hardware spec.',
  },
  {
    protocol: 'MQTT_GATEWAY',
    label: 'Unsupported',
    tone: 'danger',
    note: 'MQTT telemetry broker ingress is not implemented yet.',
  },
  {
    protocol: 'GT06',
    label: 'Unsupported',
    tone: 'danger',
    note: 'Concox/GT06 protocol variants remain explicitly blocked until real packet captures and protocol manual are confirmed.',
  },
];

export default function IntegrationsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [providers, setProviders] = useState<GpsProviderCatalogView[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConfigView[]>([]);
  const [devices, setDevices] = useState<GpsDeviceView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const [providerCode, setProviderCode] = useState('');
  const [integrationName, setIntegrationName] = useState('');
  const [ownershipMode, setOwnershipMode] = useState<HardwareOwnershipMode>(
    HardwareOwnershipMode.CUSTOMER_OWNED,
  );
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});
  const [revealedFields, setRevealedFields] = useState<Record<string, boolean>>({});
  const [formFieldErrors, setFormFieldErrors] = useState<Record<string, string>>({});
  const [submittingIntegration, setSubmittingIntegration] = useState(false);

  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verificationResults, setVerificationResults] = useState<
    Record<string, IntegrationVerificationResult>
  >({});

  const [rotatingIntegrationId, setRotatingIntegrationId] = useState<string | null>(null);
  const [rotateValues, setRotateValues] = useState<Record<string, string>>({});
  const [revealedRotateFields, setRevealedRotateFields] = useState<Record<string, boolean>>({});
  const [rotateFieldErrors, setRotateFieldErrors] = useState<Record<string, string>>({});
  const [rotatingSubmitting, setRotatingSubmitting] = useState(false);
  const [syncingDevicesId, setSyncingDevicesId] = useState<string | null>(null);
  const [syncingTelemetryId, setSyncingTelemetryId] = useState<string | null>(null);

  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [deviceIdentifier, setDeviceIdentifier] = useState('');
  const [imeiOrSerial, setImeiOrSerial] = useState('');
  const [hardwareModel, setHardwareModel] = useState('');
  const [pairVehicleId, setPairVehicleId] = useState('');
  const [pairingDeviceTargets, setPairingDeviceTargets] = useState<Record<string, string>>({});
  const [reconcileTargets, setReconcileTargets] = useState<Record<string, boolean>>({});
  const [registeringDevice, setRegisteringDevice] = useState(false);
  const [pairingDeviceId, setPairingDeviceId] = useState<string | null>(null);
  const [unpairingDeviceId, setUnpairingDeviceId] = useState<string | null>(null);
  const [simulatingDeviceId, setSimulatingDeviceId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, i, d, v] = await Promise.all([
        apiCall<GpsProviderCatalogView[]>('/gps/providers'),
        apiCall<IntegrationConfigView[]>('/gps/integrations'),
        apiCall<GpsDeviceView[]>('/gps/devices'),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
      ]);
      setProviders(p);
      setIntegrations(i);
      setDevices(d);
      setVehicles(v);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load GPS integrations.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  // Ensure transient secret drafts are wiped from React state on unmount.
  useEffect(() => {
    return () => {
      setCredentialValues({});
      setRotateValues({});
      setRevealedFields({});
      setRevealedRotateFields({});
    };
  }, []);

  const providerDescriptors = useMemo(
    () => providers.map((provider) => resolveProviderDescriptor(provider)),
    [providers],
  );

  const providerMap = useMemo(() => {
    const map = new Map<string, GpsProviderCatalogView>();
    for (const provider of providers) {
      map.set(provider.code.trim().toUpperCase(), provider);
    }
    return map;
  }, [providers]);

  const effectiveProviderCode = useMemo(() => {
    if (providerCode && providerDescriptors.some((d) => d.code === providerCode)) {
      return providerCode;
    }
    const preferred =
      providerDescriptors.find((d) => d.isSupported && !d.isSimulator) ?? providerDescriptors[0];
    return preferred?.code ?? '';
  }, [providerCode, providerDescriptors]);

  const selectedDescriptor = useMemo(
    () => providerDescriptors.find((d) => d.code === effectiveProviderCode) ?? null,
    [effectiveProviderCode, providerDescriptors],
  );

  const handleSelectProvider = (nextCode: string) => {
    setProviderCode(nextCode);
    setCredentialValues({});
    setRevealedFields({});
    setFormFieldErrors({});
    setError(null);
  };

  const handleCreateIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setInfoNotice(null);

    const validation = validateIntegrationSubmission(
      selectedDescriptor,
      integrationName,
      credentialValues,
    );
    if (!validation.valid || !selectedDescriptor) {
      setFormFieldErrors(validation.fieldErrors);
      setError(validation.formError ?? 'Invalid integration configuration.');
      return;
    }

    setFormFieldErrors({});
    setSubmittingIntegration(true);
    try {
      const created = await apiCall<IntegrationConfigView>('/gps/integrations', {
        method: 'POST',
        body: {
          providerCode: selectedDescriptor.code,
          name: validation.name,
          ownershipMode,
          credentials: validation.credentials,
        },
      });
      setIntegrationName('');
      setCredentialValues({});
      setRevealedFields({});

      if (selectedDescriptor.isSimulator) {
        setInfoNotice(
          `Saved "${created.name}" as Development Simulator (tags telemetry isSimulated=true; never real production GPS hardware).`,
        );
      } else if (selectedDescriptor.supportsPolling && !selectedDescriptor.supportsWebhook) {
        setNotice(
          `Configuration saved for "${created.name}" (${created.providerCode}) with AES-256-GCM encrypted credentials. Status: Configuration saved — click Check Status or Sync Devices / Sync Telemetry below to verify live provider API connectivity.`,
        );
      } else if (selectedDescriptor.supportsPolling && selectedDescriptor.supportsWebhook) {
        setNotice(
          `Configuration saved for "${created.name}" (${created.providerCode}) with AES-256-GCM encrypted credentials. Status: Configuration saved — click Check Status / Sync Telemetry or deliver signed webhooks to ${created.webhookIngestPath ?? `/api/v1/gps/webhooks/${created.id}`}.`,
        );
      } else {
        setNotice(
          `Configuration saved for "${created.name}" (${created.providerCode}) with AES-256-GCM encrypted credentials. Status: Configuration saved — awaiting verified inbound webhook delivery at ${created.webhookIngestPath ?? `/api/v1/gps/webhooks/${created.id}`}.`,
        );
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create integration.');
    } finally {
      setSubmittingIntegration(false);
    }
  };

  const handleVerifyIntegration = async (integrationId: string) => {
    setError(null);
    setNotice(null);
    setInfoNotice(null);
    setVerifyingId(integrationId);
    try {
      const result = await apiCall<IntegrationVerificationResult>(
        `/gps/integrations/${integrationId}/verify`,
        { method: 'POST' },
      );
      setVerificationResults((prev) => ({ ...prev, [integrationId]: result }));

      if (result.verified) {
        setNotice(result.detail);
      } else if (result.connectionStatus === 'FAILED' || result.connectionStatus === 'UNSUPPORTED') {
        setError(result.detail);
      } else {
        setInfoNotice(result.detail);
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to verify integration.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleRotateCredentials = async (e: React.FormEvent, cfg: IntegrationConfigView) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setInfoNotice(null);

    const catalogProvider = providerMap.get(cfg.providerCode.trim().toUpperCase());
    const descriptor = catalogProvider ? resolveProviderDescriptor(catalogProvider) : null;
    if (!descriptor || !descriptor.isSupported) {
      setError(`Provider ${cfg.providerCode} is not supported for credential updates.`);
      return;
    }

    const validation = validateProviderCredentialValues(
      descriptor.code,
      descriptor.credentialFields,
      buildCredentialInputForFields(descriptor.credentialFields, rotateValues),
    );
    if (!validation.valid) {
      setRotateFieldErrors(validation.fieldErrors);
      setError(validation.message ?? 'Invalid credential values.');
      return;
    }

    setRotateFieldErrors({});
    setRotatingSubmitting(true);
    try {
      const updated = await apiCall<IntegrationConfigView>(
        `/gps/integrations/${cfg.id}/credentials`,
        {
          method: 'PATCH',
          body: { credentials: validation.normalized },
        },
      );
      setRotateValues({});
      setRevealedRotateFields({});
      setRotatingIntegrationId(null);
      setInfoNotice(
        `Rotated encrypted credentials for "${updated.name}". Status reset to Configuration saved until verified webhook telemetry or provider sync completes under the new credentials.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to rotate credentials.');
    } finally {
      setRotatingSubmitting(false);
    }
  };

  const handleSyncDevices = async (cfg: IntegrationConfigView) => {
    setError(null);
    setNotice(null);
    setInfoNotice(null);
    setSyncingDevicesId(cfg.id);
    try {
      const res = await apiCall<GpsDeviceSyncResultView>(
        `/gps/integrations/${cfg.id}/sync-devices`,
        { method: 'POST' },
      );
      setNotice(
        `Synced devices for "${cfg.name}" (${res.providerCode}): discovered=${res.discovered}, created=${res.created}, updated=${res.updated}, skipped=${res.skippedExisting}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sync provider devices.');
    } finally {
      setSyncingDevicesId(null);
    }
  };

  const handleSyncTelemetry = async (cfg: IntegrationConfigView) => {
    setError(null);
    setNotice(null);
    setInfoNotice(null);
    setSyncingTelemetryId(cfg.id);
    try {
      const res = await apiCall<GpsProviderSyncResultView>(
        `/gps/integrations/${cfg.id}/sync`,
        { method: 'POST' },
      );
      if (res.accepted > 0 || res.duplicates > 0) {
        setNotice(
          `Synced telemetry for "${cfg.name}" (${res.providerCode}): accepted=${res.accepted}, duplicates=${res.duplicates}, rejected=${res.rejected}, pages=${res.pagesFetched}.`,
        );
      } else {
        setInfoNotice(
          `Polled "${cfg.name}" (${res.providerCode}) across ${res.pagesFetched} page(s): accepted=0, duplicates=0, rejected=${res.rejected}. Register/pair devices before expecting live coordinates.`,
        );
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sync telemetry.');
    } finally {
      setSyncingTelemetryId(null);
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (registeringDevice) return;
    setError(null);
    setNotice(null);
    setInfoNotice(null);

    const trimmedIdentifier = deviceIdentifier.trim();
    if (!selectedIntegrationId) {
      setError('Select an existing GPS integration configuration before registering a device.');
      return;
    }
    if (trimmedIdentifier.length === 0 || trimmedIdentifier.length > 120) {
      setError('Provide a valid GPS device identifier (1-120 characters).');
      return;
    }

    setRegisteringDevice(true);
    try {
      await apiCall('/gps/devices', {
        method: 'POST',
        body: {
          integrationConfigId: selectedIntegrationId,
          deviceIdentifier: trimmedIdentifier,
          ...(imeiOrSerial.trim() ? { imeiOrSerial: imeiOrSerial.trim() } : {}),
          ...(hardwareModel.trim() ? { hardwareModel: hardwareModel.trim() } : {}),
          ...(pairVehicleId ? { vehicleId: pairVehicleId } : {}),
        },
      });
      setDeviceIdentifier('');
      setImeiOrSerial('');
      setHardwareModel('');
      setPairVehicleId('');
      setNotice('GPS device registered within subscription device limit.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to register device.');
    } finally {
      setRegisteringDevice(false);
    }
  };

  const handlePairExistingDevice = async (deviceId: string) => {
    const targetVehicleId = pairingDeviceTargets[deviceId];
    if (!targetVehicleId || pairingDeviceId === deviceId) return;
    setError(null);
    setNotice(null);
    setPairingDeviceId(deviceId);
    const reconcile = Boolean(reconcileTargets[deviceId]);
    try {
      await apiCall(`/gps/devices/${deviceId}/pair`, {
        method: 'POST',
        body: reconcile
          ? { vehicleId: targetVehicleId, reconcileUnassignedTelemetry: true }
          : { vehicleId: targetVehicleId },
      });
      setNotice('GPS device paired to vehicle cleanly.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to pair GPS device.');
    } finally {
      setPairingDeviceId(null);
    }
  };

  const handleUnpairDevice = async (deviceId: string) => {
    if (unpairingDeviceId === deviceId) return;
    setError(null);
    setNotice(null);
    setUnpairingDeviceId(deviceId);
    try {
      await apiCall(`/gps/devices/${deviceId}/unpair`, { method: 'POST' });
      setNotice('GPS device unpaired cleanly while preserving historical telemetry.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to unpair GPS device.');
    } finally {
      setUnpairingDeviceId(null);
    }
  };

  const handleSimulatorTick = async (deviceId: string) => {
    if (simulatingDeviceId === deviceId) return;
    setError(null);
    setNotice(null);
    setInfoNotice(null);
    setSimulatingDeviceId(deviceId);
    try {
      const lat = 19.076 + (Math.random() - 0.5) * 0.04;
      const lng = 72.8777 + (Math.random() - 0.5) * 0.04;
      await apiCall('/gps/simulator/tick', {
        method: 'POST',
        body: { deviceId, latitude: lat, longitude: lng, speedKmh: 48, heading: 90 },
      });
      setInfoNotice('Simulated GPS tick ingested (tagged isSimulated=true). View on Live Tracking.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to send simulator tick.');
    } finally {
      setSimulatingDeviceId(null);
    }
  };

  const canManage = hasPermission(PermissionCode.INTEGRATIONS_MANAGE);
  if (loading) return <LoadingState label="Loading GPS hardware & provider onboarding..." />;

  const selectedCatalogStatus = selectedDescriptor
    ? getConnectionStatusDisplay(deriveProviderCatalogStatus(selectedDescriptor, integrations))
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="GPS Hardware & Integrations"
        description="Provider-driven GPS onboarding for Simulator, Generic/Third-Party Webhooks, and OEM API adapters (Samsara & MyGeotab software integration, external sandbox pending)."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}
      {infoNotice ? <InfoBanner message={infoNotice} /> : null}

      <InfoBanner message="Map providers render tiles only. SIMULATOR emits synthetic development telemetry (isSimulated=true) and must never be treated as production GPS hardware. Saving webhook credentials stores AES-256-GCM configuration without claiming live connectivity until verified telemetry arrives." />

      <Panel
        title="Available GPS Provider Catalog"
        subtitle="Select a supported provider below to view required configuration fields and protocol capabilities."
      >
        {providerDescriptors.length === 0 ? (
          <EmptyState
            title="No GPS providers published"
            description="Verify backend seed data via GET /api/v1/gps/providers."
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            {providerDescriptors.map((descriptor) => {
              const catalogStatus = getConnectionStatusDisplay(
                deriveProviderCatalogStatus(descriptor, integrations),
              );
              const isSelected = descriptor.code === selectedDescriptor?.code;
              return (
                <button
                  key={descriptor.code}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleSelectProvider(descriptor.code)}
                  className={`rounded-xl border p-4 text-left transition ${
                    isSelected
                      ? 'border-sky-600 bg-sky-50/60 ring-1 ring-sky-600'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{descriptor.code}</span>
                    <StatusBadge label={catalogStatus.label} tone={catalogStatus.tone} />
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-700">{descriptor.name}</p>
                  <p className="mt-1.5 text-xs text-slate-600">{descriptor.description}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <StatusBadge
                      label={
                        descriptor.supportedProtocols.length > 0
                          ? descriptor.supportedProtocols.join(', ')
                          : 'NO PROTOCOL'
                      }
                      tone={descriptor.isSupported ? 'neutral' : 'danger'}
                    />
                    <StatusBadge
                      label={descriptor.hardwareVerificationStatus}
                      tone={descriptor.isSupported ? 'info' : 'danger'}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Panel>

      {canManage ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Panel
            title="Step 1: Configure GPS Provider Integration"
            subtitle={
              selectedCatalogStatus
                ? `Current catalog state: ${selectedCatalogStatus.label}`
                : 'Select a provider to configure.'
            }
          >
            <form onSubmit={handleCreateIntegration} noValidate className="space-y-4">
              <div>
                <label
                  htmlFor="gps-provider-select"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  GPS Provider
                </label>
                <select
                  id="gps-provider-select"
                  value={effectiveProviderCode}
                  onChange={(e) => handleSelectProvider(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {providerDescriptors.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} ({p.code}){p.isSupported ? '' : ' — UNSUPPORTED'}
                    </option>
                  ))}
                </select>
              </div>

              {selectedDescriptor && !selectedDescriptor.isSupported ? (
                <ErrorBanner
                  message={
                    selectedDescriptor.unsupportedReason ??
                    `Provider ${selectedDescriptor.code} is not implemented or supported yet.`
                  }
                />
              ) : null}

              {selectedDescriptor?.isSimulator && selectedDescriptor.isSupported ? (
                <div
                  role="note"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900"
                >
                  <p className="font-semibold">Development Simulator Mode Only</p>
                  <p className="mt-1">
                    Requires zero external credentials. Telemetry ingested under SIMULATOR is
                    permanently marked <code>isSimulated=true</code> and never counts as a live
                    production GPS integration.
                  </p>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="integration-name-input"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Integration Name
                </label>
                <input
                  id="integration-name-input"
                  required
                  minLength={2}
                  maxLength={120}
                  disabled={!selectedDescriptor?.isSupported}
                  placeholder={
                    selectedDescriptor?.isSimulator
                      ? 'e.g. Mumbai Dev Simulator'
                      : 'e.g. Mumbai Fleet Webhook Gateway'
                  }
                  value={integrationName}
                  onChange={(e) => setIntegrationName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                />
                {formFieldErrors['name'] ? (
                  <p className="mt-1 text-xs text-rose-700">{formFieldErrors['name']}</p>
                ) : null}
              </div>

              <div>
                <label
                  htmlFor="ownership-mode-select"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Hardware Ownership Mode
                </label>
                <select
                  id="ownership-mode-select"
                  disabled={!selectedDescriptor?.isSupported}
                  value={ownershipMode}
                  onChange={(e) => setOwnershipMode(e.target.value as HardwareOwnershipMode)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                >
                  {Object.values(HardwareOwnershipMode).map((om) => (
                    <option key={om} value={om}>
                      {om}
                    </option>
                  ))}
                </select>
              </div>

              {selectedDescriptor?.isSupported
                ? selectedDescriptor.credentialFields.map((field) => {
                    const inputId = `credential-field-${field.key}`;
                    const isSecret = field.type === 'secret';
                    const isRevealed = Boolean(revealedFields[field.key]);
                    return (
                      <div key={field.key}>
                        <div className="mb-1 flex items-center justify-between">
                          <label htmlFor={inputId} className="text-xs font-medium text-slate-700">
                            {field.label}
                            {field.required ? ' *' : ''}
                          </label>
                          {isSecret ? (
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedFields((prev) => ({
                                  ...prev,
                                  [field.key]: !prev[field.key],
                                }))
                              }
                              className="text-xs font-medium text-sky-700 hover:underline"
                            >
                              {isRevealed ? 'Hide secret' : 'Show secret'}
                            </button>
                          ) : null}
                        </div>
                        <input
                          id={inputId}
                          type={
                            isSecret
                              ? isRevealed
                                ? 'text'
                                : 'password'
                              : field.type === 'url'
                                ? 'url'
                                : 'text'
                          }
                          required={field.required}
                          minLength={field.minLength}
                          maxLength={field.maxLength}
                          autoComplete={field.autoComplete ?? 'off'}
                          placeholder={field.placeholder ?? ''}
                          value={credentialValues[field.key] ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCredentialValues((prev) => ({ ...prev, [field.key]: val }));
                          }}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        {field.description ? (
                          <p className="mt-1 text-xs text-slate-500">{field.description}</p>
                        ) : null}
                        {formFieldErrors[field.key] ? (
                          <p className="mt-1 text-xs text-rose-700">{formFieldErrors[field.key]}</p>
                        ) : null}
                      </div>
                    );
                  })
                : null}

              {selectedDescriptor?.isSupported && selectedDescriptor.webhookSpec ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                  <p className="font-semibold text-slate-900">
                    Webhook Signing Contract ({selectedDescriptor.code})
                  </p>
                  <p className="mt-1">
                    Timestamp header: <code>{selectedDescriptor.webhookSpec.timestampHeader}</code> ·
                    Signature header: <code>{selectedDescriptor.webhookSpec.signatureHeader}</code> (
                    <code>{selectedDescriptor.webhookSpec.signatureFormat}</code>)
                  </p>
                  <p className="mt-0.5">
                    Signed bytes: <code>{selectedDescriptor.webhookSpec.signingPayloadSpec}</code>
                    {selectedDescriptor.webhookSpec.replayNonceHeader ? (
                      <>
                        {' '}
                        · Nonce/ID:{' '}
                        <code>{selectedDescriptor.webhookSpec.replayNonceHeader}</code>
                      </>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-slate-600">
                    {selectedDescriptor.webhookSpec.payloadShapeDescription}
                  </p>
                </div>
              ) : null}

              <Button
                type="submit"
                disabled={!selectedDescriptor?.isSupported || submittingIntegration}
              >
                {submittingIntegration
                  ? 'Saving Configuration...'
                  : selectedDescriptor?.isSimulator
                    ? 'Save Development Simulator'
                    : 'Save Integration'}
              </Button>
            </form>
          </Panel>

          <Panel title="Step 2: Register & Pair GPS Device">
            <form onSubmit={handleRegisterDevice} noValidate className="space-y-3">
              <div>
                <label
                  htmlFor="device-integration-select"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Integration Config
                </label>
                <select
                  id="device-integration-select"
                  required
                  value={selectedIntegrationId}
                  onChange={(e) => setSelectedIntegrationId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select Integration Config...</option>
                  {integrations.map((cfg) => (
                    <option key={cfg.id} value={cfg.id}>
                      {cfg.name} ({cfg.providerCode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="device-identifier-input"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Device Identifier
                </label>
                <input
                  id="device-identifier-input"
                  required
                  placeholder="Device Identifier (e.g. HW-UNIT-01 or SIM-01)"
                  value={deviceIdentifier}
                  onChange={(e) => setDeviceIdentifier(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  aria-label="IMEI or Serial (optional)"
                  placeholder="IMEI or Serial (optional)"
                  value={imeiOrSerial}
                  onChange={(e) => setImeiOrSerial(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  aria-label="Hardware Model (optional)"
                  placeholder="Hardware Model (optional)"
                  value={hardwareModel}
                  onChange={(e) => setHardwareModel(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <select
                aria-label="Pair to Vehicle (optional)"
                value={pairVehicleId}
                onChange={(e) => setPairVehicleId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Pair to Vehicle (optional)...</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.registrationNumber} — {v.name}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={registeringDevice}>
                {registeringDevice ? 'Registering...' : 'Register Device'}
              </Button>
            </form>
          </Panel>
        </div>
      ) : null}

      <Panel
        title={`Configured GPS Integrations (${integrations.length})`}
        subtitle="Credentials are AES-256-GCM encrypted at rest and never returned in API responses."
      >
        {integrations.length === 0 ? (
          <EmptyState
            title="No integrations configured"
            description="Configure Simulator, Generic Webhook, or Third-Party Webhook in Step 1 above."
          />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {integrations.map((cfg) => {
              const catalogProvider = providerMap.get(cfg.providerCode.trim().toUpperCase());
              const descriptor = catalogProvider
                ? resolveProviderDescriptor(catalogProvider)
                : null;
              const derivedStatus = resolveConfiguredIntegrationStatus(cfg, catalogProvider);
              const statusDisplay = getConnectionStatusDisplay(derivedStatus);
              const latestCheck = verificationResults[cfg.id];
              const isRotating = rotatingIntegrationId === cfg.id;

              return (
                <li key={cfg.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-slate-900">{cfg.name}</p>
                        <StatusBadge label={statusDisplay.label} tone={statusDisplay.tone} />
                        <StatusBadge label={cfg.providerCode} tone="neutral" />
                        <StatusBadge label={cfg.ownershipMode} tone="neutral" />
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {latestCheck?.detail ?? cfg.connectionStatusDetail ?? statusDisplay.defaultDetail}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Last telemetry sync:{' '}
                        {cfg.lastSyncedAt
                          ? new Date(cfg.lastSyncedAt).toLocaleString()
                          : 'Never'}
                        {cfg.deviceCount !== undefined ? ` · Devices: ${cfg.deviceCount}` : ''}
                      </p>
                      {cfg.webhookIngestPath ? (
                        <p className="mt-1 text-xs text-slate-600">
                          Webhook ingest path: <code>{cfg.webhookIngestPath}</code>
                        </p>
                      ) : null}
                    </div>

                    {canManage ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          disabled={verifyingId === cfg.id}
                          onClick={() => void handleVerifyIntegration(cfg.id)}
                        >
                          {verifyingId === cfg.id ? 'Checking...' : 'Check Status'}
                        </Button>
                        {descriptor?.supportsPolling && descriptor.isSupported ? (
                          <>
                            <Button
                              variant="secondary"
                              disabled={syncingDevicesId === cfg.id}
                              onClick={() => void handleSyncDevices(cfg)}
                            >
                              {syncingDevicesId === cfg.id ? 'Syncing Devices...' : 'Sync Devices'}
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={syncingTelemetryId === cfg.id}
                              onClick={() => void handleSyncTelemetry(cfg)}
                            >
                              {syncingTelemetryId === cfg.id ? 'Syncing...' : 'Sync Telemetry'}
                            </Button>
                          </>
                        ) : null}
                        {descriptor && descriptor.isSupported && descriptor.credentialFields.length > 0 ? (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setRotatingIntegrationId(isRotating ? null : cfg.id);
                              setRotateValues({});
                              setRevealedRotateFields({});
                              setRotateFieldErrors({});
                            }}
                          >
                            {isRotating ? 'Cancel Rotation' : 'Rotate Credentials'}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {isRotating && descriptor ? (
                    <form
                      noValidate
                      onSubmit={(e) => void handleRotateCredentials(e, cfg)}
                      className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
                    >
                      {descriptor.credentialFields.map((field) => {
                        const rotateInputId = `rotate-${cfg.id}-${field.key}`;
                        const isSecret = field.type === 'secret';
                        const isRevealed = Boolean(revealedRotateFields[rotateInputId]);
                        return (
                          <div key={field.key}>
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <label
                                htmlFor={rotateInputId}
                                className="block text-xs font-medium text-slate-700"
                              >
                                New {field.label}
                              </label>
                              {isSecret ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedRotateFields((prev) => ({
                                      ...prev,
                                      [rotateInputId]: !prev[rotateInputId],
                                    }))
                                  }
                                  className="text-xs font-medium text-indigo-700 hover:text-indigo-900"
                                >
                                  {isRevealed ? 'Hide secret' : 'Show secret'}
                                </button>
                              ) : null}
                            </div>
                            <input
                              id={rotateInputId}
                              type={
                                isSecret
                                  ? isRevealed
                                    ? 'text'
                                    : 'password'
                                  : field.type === 'url'
                                    ? 'url'
                                    : 'text'
                              }
                              required={field.required}
                              minLength={field.minLength}
                              maxLength={field.maxLength}
                              autoComplete={field.autoComplete ?? (isSecret ? 'new-password' : 'off')}
                              placeholder={field.placeholder ?? ''}
                              value={rotateValues[field.key] ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setRotateValues((prev) => ({ ...prev, [field.key]: val }));
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                            />
                            {rotateFieldErrors[field.key] ? (
                              <p className="mt-1 text-xs text-rose-700">
                                {rotateFieldErrors[field.key]}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                      <Button type="submit" disabled={rotatingSubmitting}>
                        {rotatingSubmitting ? 'Updating...' : 'Save Rotated Credentials'}
                      </Button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title={`Registered GPS Devices (${devices.length})`}>
        {devices.length === 0 ? (
          <EmptyState
            title="No GPS devices registered"
            description="Create an integration and register your first device above."
          />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {devices.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-slate-900">{d.deviceIdentifier}</p>
                  <p className="text-xs text-slate-500">
                    Vehicle: {d.assignedVehicleRegistration ?? d.vehicleId ?? 'Unpaired'}
                    {d.hardwareModel ? ` · Model: ${d.hardwareModel}` : ''}
                    {' · '}Last telemetry:{' '}
                    {d.lastTelemetryAt ? new Date(d.lastTelemetryAt).toLocaleString() : 'Never'}
                    {d.lastLatitude != null && d.lastLongitude != null
                      ? ` · Last coords: ${d.lastLatitude.toFixed(4)}, ${d.lastLongitude.toFixed(4)}`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {d.isSimulated ? <StatusBadge label="SIMULATED" tone="warning" /> : null}
                  {d.locationClassification ? (
                    <StatusBadge
                      label={d.locationClassification}
                      tone={
                        d.locationClassification === 'LIVE'
                          ? 'success'
                          : d.locationClassification === 'STALE' ||
                              d.locationClassification === 'LAST_KNOWN'
                            ? 'warning'
                            : 'neutral'
                      }
                    />
                  ) : null}
                  <StatusBadge label={d.connectionStatus} />
                  {canManage && !d.vehicleId && vehicles.length > 0 ? (
                    <>
                      <select
                        aria-label={`Pair vehicle for ${d.deviceIdentifier}`}
                        value={pairingDeviceTargets[d.id] ?? ''}
                        onChange={(e) => {
                          const targetId = e.target.value;
                          setPairingDeviceTargets((prev) => ({ ...prev, [d.id]: targetId }));
                        }}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      >
                        <option value="">Pair vehicle...</option>
                        {vehicles.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.registrationNumber}
                          </option>
                        ))}
                      </select>
                      <label className="flex items-center gap-1 text-xs text-slate-600">
                        <input
                          type="checkbox"
                          checked={Boolean(reconcileTargets[d.id])}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setReconcileTargets((prev) => ({ ...prev, [d.id]: checked }));
                          }}
                        />
                        Reconcile pings
                      </label>
                      <Button
                        variant="secondary"
                        disabled={!pairingDeviceTargets[d.id] || pairingDeviceId === d.id}
                        onClick={() => void handlePairExistingDevice(d.id)}
                      >
                        {pairingDeviceId === d.id ? 'Pairing...' : 'Pair'}
                      </Button>
                    </>
                  ) : null}
                  {canManage && d.vehicleId ? (
                    <Button
                      variant="secondary"
                      disabled={unpairingDeviceId === d.id}
                      onClick={() => void handleUnpairDevice(d.id)}
                    >
                      {unpairingDeviceId === d.id ? 'Unpairing...' : 'Unpair'}
                    </Button>
                  ) : null}
                  {canManage && d.isSimulated ? (
                    <Button
                      variant="secondary"
                      disabled={simulatingDeviceId === d.id}
                      onClick={() => void handleSimulatorTick(d.id)}
                    >
                      {simulatingDeviceId === d.id ? 'Sending...' : 'Send Sim Tick'}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Unimplemented & Planned Protocols"
        subtitle="Protocols without verified backend runtime listeners remain explicitly unsupported."
      >
        <ul className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
          {PLANNED_UNSUPPORTED_PROTOCOLS.map((item) => (
            <li
              key={item.protocol}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
            >
              <div>
                <p className="font-semibold text-slate-800">{item.protocol}</p>
                <p className="mt-0.5">{item.note}</p>
              </div>
              <StatusBadge label={item.label} tone={item.tone} />
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
