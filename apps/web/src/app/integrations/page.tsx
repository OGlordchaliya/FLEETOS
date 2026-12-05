'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  HardwareOwnershipMode,
  PermissionCode,
  type GpsDeviceView,
  type GpsProviderCatalogView,
  type IntegrationConfigView,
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

export default function IntegrationsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [providers, setProviders] = useState<GpsProviderCatalogView[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConfigView[]>([]);
  const [devices, setDevices] = useState<GpsDeviceView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [providerCode, setProviderCode] = useState('SIMULATOR');
  const [integrationName, setIntegrationName] = useState('');
  const [ownershipMode, setOwnershipMode] = useState<HardwareOwnershipMode>(
    HardwareOwnershipMode.CUSTOMER_OWNED,
  );
  const [webhookSecret, setWebhookSecret] = useState('');

  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [deviceIdentifier, setDeviceIdentifier] = useState('');
  const [pairVehicleId, setPairVehicleId] = useState('');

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

  const handleCreateIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/gps/integrations', {
        method: 'POST',
        body: {
          providerCode,
          name: integrationName,
          ownershipMode,
          credentials:
            providerCode === 'GENERIC_WEBHOOK' ? { webhookSecret } : { mode: 'dev_simulator' },
        },
      });
      setIntegrationName('');
      setWebhookSecret('');
      setNotice('GPS integration created with AES-256-GCM encrypted credentials.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create integration.');
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/gps/devices', {
        method: 'POST',
        body: {
          integrationConfigId: selectedIntegrationId,
          deviceIdentifier,
          ...(pairVehicleId ? { vehicleId: pairVehicleId } : {}),
        },
      });
      setDeviceIdentifier('');
      setNotice('GPS device registered within subscription device limit.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to register device.');
    }
  };

  const handleSimulatorTick = async (deviceId: string) => {
    setError(null);
    setNotice(null);
    try {
      const lat = 19.076 + (Math.random() - 0.5) * 0.04;
      const lng = 72.8777 + (Math.random() - 0.5) * 0.04;
      await apiCall('/gps/simulator/tick', {
        method: 'POST',
        body: { deviceId, latitude: lat, longitude: lng, speedKmh: 48, heading: 90 },
      });
      setNotice('Simulated GPS tick ingested (tagged isSimulated=true). View on Live Tracking.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to send simulator tick.');
    }
  };

  const canManage = hasPermission(PermissionCode.INTEGRATIONS_MANAGE);
  if (loading) return <LoadingState label="Loading GPS hardware & provider onboarding..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="GPS Hardware & Integrations"
        description="10-step customer GPS onboarding: connect authorized webhooks/hardware or development simulator."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <InfoBanner message="Map providers render tiles only. Vehicle telemetry must originate from an authorized GPS device, OEM API, webhook, or the clearly labeled development Simulator." />

      {canManage ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Panel title="Step 1: Configure GPS Provider Integration">
            <form onSubmit={handleCreateIntegration} className="space-y-3">
              <select
                value={providerCode}
                onChange={(e) => setProviderCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
              <input
                required
                placeholder="Integration Name (e.g. Mumbai Fleet Webhook)"
                value={integrationName}
                onChange={(e) => setIntegrationName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={ownershipMode}
                onChange={(e) => setOwnershipMode(e.target.value as HardwareOwnershipMode)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {Object.values(HardwareOwnershipMode).map((om) => (
                  <option key={om} value={om}>
                    {om}
                  </option>
                ))}
              </select>
              {providerCode === 'GENERIC_WEBHOOK' ? (
                <input
                  required
                  minLength={16}
                  placeholder="Webhook HMAC Secret (16+ chars)"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              ) : null}
              <Button type="submit">Save Integration</Button>
            </form>
          </Panel>

          <Panel title="Step 2: Register & Pair GPS Device">
            <form onSubmit={handleRegisterDevice} className="space-y-3">
              <select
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
              <input
                required
                placeholder="Device Identifier / IMEI"
                value={deviceIdentifier}
                onChange={(e) => setDeviceIdentifier(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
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
              <Button type="submit">Register Device</Button>
            </form>
          </Panel>
        </div>
      ) : null}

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
                    Vehicle: {d.vehicleId ?? 'Unpaired'} · Last telemetry:{' '}
                    {d.lastTelemetryAt ? new Date(d.lastTelemetryAt).toLocaleString() : 'Never'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {d.isSimulated ? <StatusBadge label="SIMULATED" tone="warning" /> : null}
                  <StatusBadge label={d.connectionStatus} />
                  {canManage && d.isSimulated && d.vehicleId ? (
                    <Button variant="secondary" onClick={() => void handleSimulatorTick(d.id)}>
                      Send Sim Tick
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
