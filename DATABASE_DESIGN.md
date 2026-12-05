# FleetOS — Database Design

**Current Implementation Status:** `CORE FLEET SCHEMA IMPLEMENTED (Phase 3/4)` — `apps/api/prisma/schema.prisma` and migrations (`20261205000001_init_security_foundation`, `20261205000002_core_fleet_modules`) define Security/IAM, Subscriptions, Invitations, Vehicles, Drivers, VehicleAssignments, Routes, Trips, TripEvents, FuelRecords, MaintenanceSchedules, MaintenanceRecords, Documents, Alerts, and Notifications with PostgreSQL RLS policies. GPS telemetry & PostGIS Geofences remain for Phase 5/7. Live migration execution awaits a running PostgreSQL instance.

---

## 1. Engine & Extensions

- **PostgreSQL 16** with **PostGIS 3.4** (`postgis`, `pgcrypto`)
- **Prisma ORM** (`apps/api/prisma/schema.prisma`) + raw SQL migrations for PostGIS `geometry` columns, GiST spatial indexes, and PostgreSQL Row-Level Security (RLS) policies.
- **Redis 7** for telemetry latest-state caching, session/rate-limit stores, and BullMQ queues.

## 2. Core Entities & Relationships

### Identity, Tenancy & Billing
- `User` (`id`, `email` unique, `passwordHash`, `fullName`, `phone`, `emailVerifiedAt`, `mfaEnabled`, `mfaSecretEncrypted`, `isPlatformSuperAdmin`, `status`, timestamps)
- `Organization` (`id`, `name`, `slug` unique, `timezone`, `currency`, `distanceUnit`, `status`, timestamps)
- `OrganizationMembership` (`id`, `organizationId`, `userId`, `roleId` / `role`, `status`, `joinedAt`) — unique `(organizationId, userId)`
- `Role` & `Permission` (granular permission codes mapped to roles: Super Admin, Org Owner, Org Admin, Fleet Manager, Operations Manager, Dispatcher, Driver, Accountant, Viewer, plus Maintenance Manager)
- `UserSession` (`id`, `userId`, `activeOrganizationId`, `refreshTokenHash`, `ipAddress`, `userAgent`, `expiresAt`, `revokedAt`)
- `AuthToken` (email verification & password reset single-use hashed tokens)
- `Subscription` (`id`, `organizationId`, `planTier`, `status`, `trialEndsAt`, `limitsJson`, timestamps)
- `PaymentRecord` (`id`, `organizationId`, `subscriptionId`, `provider`, `externalRef`, `amountCents`, `currency`, `status`, `recordedAt`) — no raw card data stored

### Fleet Operations
- `Vehicle` (`id`, `organizationId`, `registrationNumber`, `name`, `vehicleType`, `manufacturer`, `model`, `year`, `fuelType`, `odometerKm`, `status`, `insurancePolicyNo`, `insuranceExpiry`, `registrationExpiry`, `fitnessExpiry`, `permitExpiry`, `archivedAt`, timestamps) — unique `(organizationId, registrationNumber)`
- `Driver` (`id`, `organizationId`, `userId` nullable, `employeeId`, `fullName`, `phone`, `email`, `licenceNumber`, `licenceExpiry`, `status`, `archivedAt`, timestamps) — PII guarded by RBAC
- `VehicleAssignment` (`id`, `organizationId`, `vehicleId`, `driverId`, `assignedAt`, `unassignedAt`, `isActive`)
- `Route` (`id`, `organizationId`, `name`, `originLabel`, `originCoords`, `destinationLabel`, `destinationCoords`, `waypointsJson`, `plannedDistanceKm`, `estimatedDurationMin`, `polyline`)
- `Trip` (`id`, `organizationId`, `routeId`, `vehicleId`, `driverId`, `status`, `origin`, `destination`, `plannedDeparture`, `expectedArrival`, `actualDeparture`, `actualArrival`, `distanceTravelledKm`, `actualPath` `geometry(LineString, 4326)`, timestamps)

### GPS, Telemetry & Geofencing
- `GPSProvider` (`id`, `code`, `name`, `integrationMode`, `requiresApproval`, `isActive`)
- `IntegrationConfig` (`id`, `organizationId`, `providerId`, `name`, `ownershipMode`, `credentialsEncrypted`, `webhookSecretHash`, `status`, `lastSyncedAt`)
- `GPSDevice` (`id`, `organizationId`, `integrationConfigId`, `vehicleId`, `deviceIdentifier`, `imeiOrSerial`, `connectionStatus`, `lastTelemetryAt`, `isSimulated`)
- `TelemetryEvent` (`id`, `organizationId`, `deviceId`, `vehicleId`, `latitude`, `longitude`, `location` `geometry(Point, 4326)`, `speedKmh`, `heading`, `ignitionOn`, `odometerKm`, `accuracyMeters`, `dataSource`, `isSimulated`, `recordedAt`, `receivedAt`) — unique `(deviceId, recordedAt)` for dedup, indexed `(organizationId, vehicleId, recordedAt DESC)`, GiST on `location`
- `VehicleLocation` (materialized latest state per `(organizationId, vehicleId)` with `connectionStatus` and `lastUpdatedAt`)
- `Geofence` (`id`, `organizationId`, `name`, `zoneType`, `shapeType`, `radiusMeters`, `boundary` `geometry(Geometry, 4326)`, `isEnabled`) — GiST index on `boundary`
- `GeofenceEvent` (`id`, `organizationId`, `geofenceId`, `vehicleId`, `eventType`, `telemetryEventId`, `occurredAt`)

### Costs, Compliance & Governance
- `FuelRecord` (`id`, `organizationId`, `vehicleId`, `driverId`, `liters`, `costAmount`, `currency`, `stationName`, `odometerKm`, `dataSource`, `isEstimated`, `recordedAt`)
- `MaintenanceSchedule` & `MaintenanceRecord` (`id`, `organizationId`, `vehicleId`, `scheduleId`, `type`, `description`, `partsCost`, `laborCost`, `totalCost`, `downtimeHours`, `nextServiceDate`, `nextServiceOdometerKm`, `servicedAt`, `status`)
- `Document` (`id`, `organizationId`, `entityType`, `entityId`, `title`, `category`, `storageKey`, `mimeType`, `sizeBytes`, `expiresAt`, `uploadedById`)
- `Notification` & `Alert` (`id`, `organizationId`, `userId`, `vehicleId`, `type`, `priority`, `status`, `dedupKey`, `message`, `readAt`, `triggeredAt`, `resolvedAt`)
- `AuditLog` (`id`, `organizationId`, `actorUserId`, `action`, `resourceType`, `resourceId`, `metadataJson`, `ipAddress`, `createdAt`)

## 3. Data Integrity, Transactions & Retention

- **Transactions:** Multi-step mutations (e.g., org signup + owner membership + trial subscription; device pairing; trip completion + odometer update) execute inside `prisma.$transaction(...)`.
- **RLS & Tenant Safety:** Every tenant table includes `organization_id NOT NULL` + RLS policy matching `current_setting('app.current_organization_id', true)`.
- **Retention:** High-volume `TelemetryEvent` rows are partitioned/archived by retention tier (`Subscription.limitsJson.telemetryRetentionDays`) while preserving `VehicleLocation` and trip summaries.
