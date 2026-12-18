import { GeotabGpsAdapter } from './geotab.adapter';
import { GpsAdapterRegistry } from './gps-provider-adapter.interface';
import { ProtocolAdapterRegistry } from './protocol-ingestion.interface';
import { SamsaraGpsAdapter } from './samsara.adapter';
import { TeltonikaCodec8ProtocolAdapter } from './teltonika-codec8.adapter';

/**
 * Builds the runtime GPS provider adapter registry with zero circular imports.
 * Registers SIMULATOR, GENERIC_WEBHOOK, THIRD_PARTY_WEBHOOK, SAMSARA (D-04), and GEOTAB (D-05).
 */
export function createDefaultGpsAdapterRegistry(): GpsAdapterRegistry {
  const registry = new GpsAdapterRegistry();
  registry.register(new SamsaraGpsAdapter());
  registry.register(new GeotabGpsAdapter());
  return registry;
}

/**
 * Builds the runtime GPS protocol decoder registry with zero circular imports.
 * Replaces the pre-Stage-2 TELTONIKA_CODEC8 placeholder with the official Codec 8/8E decoder (D-06),
 * while keeping GT06, UDP_TRACKER_BINARY, and MQTT_GENERIC explicitly blocked pending device specs.
 */
export function createDefaultProtocolAdapterRegistry(): ProtocolAdapterRegistry {
  const registry = new ProtocolAdapterRegistry();
  registry.register(new TeltonikaCodec8ProtocolAdapter());
  return registry;
}
