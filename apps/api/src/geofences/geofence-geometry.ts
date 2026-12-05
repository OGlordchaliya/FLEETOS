import { GeofencePoint, GeofenceShapeType } from '@fleetos/shared-types';

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceMeters(a: GeofencePoint, b: GeofencePoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;

  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isPointInPolygon(
  point: GeofencePoint,
  polygon: readonly GeofencePoint[],
): boolean {
  if (polygon.length < 3) return false;

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!pi || !pj) continue;

    const intersects =
      pi.lng > point.lng !== pj.lng > point.lng &&
      point.lat < ((pj.lat - pi.lat) * (point.lng - pi.lng)) / (pj.lng - pi.lng) + pi.lat;

    if (intersects) inside = !inside;
  }

  return inside;
}

export interface EvaluableGeofence {
  shapeType: GeofenceShapeType;
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  polygonPoints: readonly GeofencePoint[] | null;
}

export function isPointInsideGeofence(
  point: GeofencePoint,
  geofence: EvaluableGeofence,
): boolean {
  if (geofence.shapeType === GeofenceShapeType.CIRCLE) {
    if (
      geofence.centerLat === null ||
      geofence.centerLng === null ||
      geofence.radiusMeters === null
    ) {
      return false;
    }
    const distance = haversineDistanceMeters(point, {
      lat: geofence.centerLat,
      lng: geofence.centerLng,
    });
    return distance <= geofence.radiusMeters;
  }

  if (!geofence.polygonPoints) return false;
  return isPointInPolygon(point, geofence.polygonPoints);
}
