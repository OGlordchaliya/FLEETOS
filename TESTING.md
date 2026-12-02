# FleetOS — Testing Strategy

## Test Layers

1. **Unit Tests (Vitest / Jest):** Pure domain logic (telemetry normalization, fuel efficiency math, RBAC rules, entitlement limits, geofence anti-flap logic).
2. **Integration Tests (Supertest + Test DB):** Every API module verified against PostgreSQL + PostGIS + Redis.
3. **Tenant Isolation & RBAC Tests (Mandatory):** Explicit negative tests asserting Organization A cannot read, mutate, export, or subscribe via WebSocket to Organization B's vehicles, drivers, trips, telemetry, documents, or credentials.
4. **End-to-End Tests (Playwright):** Login/MFA, vehicle/driver onboarding, trip lifecycle, live tracking map, report export.
5. **Mobile Checks:** TypeScript typecheck, unit tests, and Expo prebuild/bundle verification.
