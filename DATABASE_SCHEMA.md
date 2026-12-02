# FleetOS — Database Schema Design

## 1. Core Principles

- **Engine:** PostgreSQL 16 + PostGIS 3.4 managed via Prisma ORM + raw SQL migrations for PostGIS `geometry` columns, GiST spatial indexes, and Row-Level Security (RLS) policies.
- **Keys & Timestamps:** UUIDv7/UUIDv4 primary keys (`id`), `created_at` and `updated_at` timestamps on all mutable tables, soft-archive (`archived_at`) on core fleet assets where history must be preserved.
- **Tenant Ownership:** Every tenant-owned table includes `organization_id` (`NOT NULL`, indexed, foreign-keyed to `organizations(id)`).

## 2. Entity-Relationship Overview

```text
Organization (1) ──< OrganizationMember >── (1) User
     │                                          │
     ├──< Subscription & Entitlement            └──< UserSession / MfaSecret
     ├──< Role & Permission (RBAC)
     ├──< Vehicle ──< VehicleAssignment >── Driver
     │       │                                  │
     │       ├──< GpsDevice ──< TelemetryRecord  │
     │       ├──< MaintenanceRecord             │
     │       ├──< FuelRecord                    │
     │       └──< Document                      │
     ├──< Route ──< Trip ──< TripEvent          │
     ├──< Geofence (PostGIS Polygon/Circle) ──< GeofenceEvent
     ├──< Alert ──< Notification
     ├──< IntegrationConfig (encrypted credentials)
     ├──< ReportJob
     └──< AuditLog
```

## 3. Core Entities

1. **Multi-Tenancy & IAM**
   - `Organization`: `id`, `name`, `slug`, `timezone`, `currency`, `distanceUnit`, `status`, `createdAt`, `updatedAt`.
   - `Subscription`: `id`, `organizationId`, `planTier` (`FREE_TRIAL` | `STARTER` | `PROFESSIONAL` | `ENTERPRISE`), `status`, `trialEndsAt`, `limitsJson`.
   - `User`: `id`, `email` (unique), `passwordHash`, `fullName`, `phone`, `emailVerifiedAt`, `mfaEnabled`, `mfaSecretEncrypted`, `isPlatformSuperAdmin`, `status`.
   - `OrganizationMember`: `id`, `organizationId`, `userId`, `role` (`ORG_OWNER` | `ORG_ADMIN` | `FLEET_MANAGER` | `OPERATIONS_MANAGER` | `MAINTENANCE_MANAGER` | `DRIVER` | `READ_ONLY`), `invitedById`, `joinedAt`.
   - `OrganizationInvitation`: `id`, `organizationId`, `email`, `role`, `tokenHash`, `expiresAt`, `acceptedAt`.
   - `UserSession`: `id`, `userId`, `activeOrganizationId`, `refreshTokenHash`, `ipAddress`, `userAgent`, `expiresAt`, `revokedAt`.
   - `AuthToken`: email verification and password reset single-use hashed tokens with expiry.

2. **Fleet Assets & People**
   - `Vehicle`: `id`, `organizationId`, `registrationNumber` (unique per org), `name`, `category`, `manufacturer`, `model`, `year`, `fuelType`, `odometerKm`, `status` (`ACTIVE` | `INACTIVE` | `MOVING` | `STOPPED` | `MAINTENANCE` | `ARCHIVED`), `insurancePolicyNo`, `insuranceExpiry`, `registrationExpiry`, `fitnessExpiry`, `permitExpiry`, `pollutionExpiry`, `archivedAt`.
   - `Driver`: `id`, `organizationId`, `userId` (optional link), `employeeId`, `fullName`, `phone`, `email`, `licenceNumber`, `licenceCategory`, `licenceExpiry`, `employmentStatus`, `availabilityStatus`, `emergencyContact`. (PII fields protected by role checks.)
   - `VehicleAssignment`: `id`, `organizationId`, `vehicleId`, `driverId`, `assignedAt`, `unassignedAt`, `isActive`.

3. **GPS Hardware, Integrations & Telemetry**
   - `GpsProvider`: catalog of supported integration types (`SIMULATOR`, `GENERIC_WEBHOOK`, `OEM_TELEMATICS`, `THIRD_PARTY_HARDWARE`).
   - `IntegrationConfig`: `id`, `organizationId`, `providerId`, `name`, `ownershipMode` (`CUSTOMER_OWNED` | `FLEETOS_MANAGED`), `credentialsEncrypted` (AES-256-GCM envelope, never returned in plaintext), `webhookSecretHash`, `status`, `lastSyncedAt`.
   - `GpsDevice`: `id`, `organizationId`, `integrationConfigId`, `vehicleId` (nullable until paired), `deviceIdentifier` (unique per provider/org), `imeiOrSerial`, `hardwareModel`, `connectionStatus` (`ONLINE` | `STALE` | `OFFLINE` | `UNCONFIGURED`), `lastTelemetryAt`, `isSimulated`.
   - `TelemetryRecord`: `id`, `organizationId`, `vehicleId`, `deviceId`, `latitude`, `longitude`, `location` (`geometry(Point, 4326)` via PostGIS), `speedKmh`, `heading`, `ignitionOn`, `odometerKm`, `accuracyMeters`, `dataSource`, `isSimulated`, `connectionStatus`, `recordedAt`, `receivedAt`.
   - Indexed on `(organizationId, vehicleId, recordedAt DESC)`, unique/dedup key on `(deviceId, recordedAt)`, and GiST index on `location`.

4. **Trips, Routes & Geofencing**
   - `Route`: `id`, `organizationId`, `name`, `originLabel`, `originCoords`, `destinationLabel`, `destinationCoords`, `waypointsJson`, `plannedDistanceKm`, `estimatedDurationMin`, `polyline`.
   - `Trip`: `id`, `organizationId`, `routeId`, `vehicleId`, `driverId`, `status` (`PLANNED` | `ASSIGNED` | `IN_PROGRESS` | `DELAYED` | `COMPLETED` | `CANCELLED`), `origin`, `destination`, `plannedDeparture`, `expectedArrival`, `actualDeparture`, `actualArrival`, `distanceTravelledKm`, `durationMin`, `actualPath` (`geometry(LineString, 4326)`).
   - `TripEvent`: `id`, `organizationId`, `tripId`, `eventType`, `latitude`, `longitude`, `notes`, `occurredAt`.
   - `Geofence`: `id`, `organizationId`, `name`, `zoneType` (`DEPOT` | `CUSTOMER` | `RESTRICTED` | `TRANSIT` | `OTHER`), `geometryType` (`POLYGON` | `CIRCLE`), `radiusMeters`, `boundary` (`geometry(Geometry, 4326)`), `isEnabled`.
   - `GeofenceVehicle`: join table assigning geofences to vehicles.
   - `GeofenceEvent`: `id`, `organizationId`, `geofenceId`, `vehicleId`, `eventType` (`ENTER` | `EXIT` | `UNEXPECTED_ACTIVITY`), `occurredAt`, `telemetryRecordId`.

5. **Fuel, Maintenance, Documents, Alerts & Governance**
   - `FuelRecord`: `id`, `organizationId`, `vehicleId`, `driverId`, `recordedAt`, `liters`, `costAmount`, `currency`, `odometerKm`, `stationName`, `dataSource` (`MANUAL_ENTRY` | `FUEL_CARD` | `TELEMETRY_SENSOR`), `isEstimated`, `receiptDocumentId`.
   - `MaintenanceSchedule`: `id`, `organizationId`, `vehicleId`, `title`, `intervalKm`, `intervalDays`, `lastServiceOdometerKm`, `lastServiceDate`, `nextDueOdometerKm`, `nextDueDate`, `isActive`.
   - `MaintenanceRecord`: `id`, `organizationId`, `vehicleId`, `scheduleId`, `type` (`PREVENTIVE` | `REPAIR` | `INSPECTION`), `description`, `serviceProvider`, `partsCost`, `laborCost`, `totalCost`, `downtimeHours`, `servicedAt`, `status`.
   - `Document`: `id`, `organizationId`, `entityType` (`VEHICLE` | `DRIVER` | `FUEL` | `MAINTENANCE` | `ORG`), `entityId`, `title`, `category`, `storageKey`, `mimeType`, `sizeBytes`, `expiresAt`, `uploadedById`.
   - `Alert`: `id`, `organizationId`, `vehicleId`, `driverId`, `tripId`, `type` (`DEVICE_OFFLINE` | `GPS_UNAVAILABLE` | `GEOFENCE_ENTER` | `GEOFENCE_EXIT` | `TRIP_DELAY` | `MAINTENANCE_DUE` | `DOCUMENT_EXPIRY` | `VEHICLE_INACTIVE` | `SPEED_THRESHOLD`), `priority` (`LOW` | `MEDIUM` | `HIGH` | `CRITICAL`), `status` (`OPEN` | `ACKNOWLEDGED` | `RESOLVED`), `dedupKey`, `description`, `triggeredAt`, `resolvedAt`, `resolvedById`.
   - `Notification`: `id`, `organizationId`, `userId`, `alertId`, `channel` (`IN_APP` | `EMAIL` | `PUSH`), `deliveryStatus`, `readAt`, `sentAt`.
   - `ReportJob`: `id`, `organizationId`, `requestedById`, `reportType`, `filtersJson`, `format` (`JSON` | `CSV` | `PDF`), `status`, `fileKey`, `createdAt`.
   - `AuditLog`: `id`, `organizationId`, `actorUserId`, `action`, `resourceType`, `resourceId`, `metadataJson`, `ipAddress`, `createdAt`.
