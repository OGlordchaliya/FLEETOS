-- FleetOS Phase C: PostGIS Extension, SRID 4326 Spatial Columns, Synchronization Triggers & GiST Indexes
-- Guarantees a single source of truth: canonical lat/lng and geofence definitions auto-sync PostGIS geometry atomically.

-- 1. Provision PostGIS spatial extension
CREATE EXTENSION IF NOT EXISTS "postgis";

-- 2. Add PostGIS geometry columns (SRID 4326 / WGS 84) alongside canonical scalar coordinates
ALTER TABLE "vehicle_locations"
  ADD COLUMN IF NOT EXISTS "geom" public.geometry(Point, 4326);

ALTER TABLE "telemetry_events"
  ADD COLUMN IF NOT EXISTS "geom" public.geometry(Point, 4326);

ALTER TABLE "geofences"
  ADD COLUMN IF NOT EXISTS "center_geom" public.geometry(Point, 4326),
  ADD COLUMN IF NOT EXISTS "boundary_geom" public.geometry(Geometry, 4326);

-- 3. Shared trigger function keeping point geometries synchronized with canonical latitude/longitude
CREATE OR REPLACE FUNCTION "public"."fn_sync_lat_lng_point_geom"()
RETURNS TRIGGER
LANGUAGE PLPGSQL
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW."latitude" IS NOT NULL
     AND NEW."longitude" IS NOT NULL
     AND NEW."latitude" BETWEEN -90 AND 90
     AND NEW."longitude" BETWEEN -180 AND 180 THEN
    NEW."geom" := public.ST_SetSRID(public.ST_MakePoint(NEW."longitude", NEW."latitude"), 4326);
  ELSE
    NEW."geom" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- 4. Trigger function keeping geofence center_geom and geodesic/polygonal boundary_geom synchronized
CREATE OR REPLACE FUNCTION "public"."fn_sync_geofence_geom"()
RETURNS TRIGGER
LANGUAGE PLPGSQL
SET search_path = pg_catalog, public
AS $$
DECLARE
  poly_geom public.geometry;
BEGIN
  IF NEW."shape_type" = 'CIRCLE' THEN
    IF NEW."center_lat" IS NOT NULL
       AND NEW."center_lng" IS NOT NULL
       AND NEW."radius_meters" IS NOT NULL
       AND NEW."radius_meters" > 0
       AND NEW."center_lat" BETWEEN -90 AND 90
       AND NEW."center_lng" BETWEEN -180 AND 180 THEN
      NEW."center_geom" := public.ST_SetSRID(public.ST_MakePoint(NEW."center_lng", NEW."center_lat"), 4326);
      NEW."boundary_geom" := public.ST_Buffer(NEW."center_geom"::public.geography, NEW."radius_meters")::public.geometry;
    ELSE
      NEW."center_geom" := NULL;
      NEW."boundary_geom" := NULL;
    END IF;
  ELSIF NEW."shape_type" = 'POLYGON' THEN
    IF NEW."polygon_json" IS NOT NULL
       AND jsonb_typeof(NEW."polygon_json") = 'array'
       AND jsonb_array_length(NEW."polygon_json") >= 3 THEN
      WITH pts AS (
        SELECT
          elem.ordinality AS ord,
          public.ST_SetSRID(
            public.ST_MakePoint((elem.val->>'lng')::double precision, (elem.val->>'lat')::double precision),
            4326
          ) AS pt
        FROM jsonb_array_elements(NEW."polygon_json") WITH ORDINALITY AS elem(val, ordinality)
        WHERE (elem.val->>'lat') IS NOT NULL
          AND (elem.val->>'lng') IS NOT NULL
          AND (elem.val->>'lat')::double precision BETWEEN -90 AND 90
          AND (elem.val->>'lng')::double precision BETWEEN -180 AND 180
      ),
      line_geom AS (
        SELECT public.ST_MakeLine(pt ORDER BY ord) AS ln, COUNT(*) AS cnt FROM pts
      ),
      closed_line AS (
        SELECT
          cnt,
          CASE
            WHEN cnt >= 3 THEN
              CASE
                WHEN public.ST_Equals(public.ST_StartPoint(ln), public.ST_EndPoint(ln)) THEN ln
                ELSE public.ST_AddPoint(ln, public.ST_StartPoint(ln))
              END
            ELSE NULL
          END AS closed_ln
        FROM line_geom
      )
      SELECT
        CASE
          WHEN cnt >= 3 AND closed_ln IS NOT NULL AND public.ST_NPoints(closed_ln) >= 4 THEN
            public.ST_MakeValid(public.ST_MakePolygon(closed_ln))
          ELSE NULL
        END
      INTO poly_geom
      FROM closed_line;

      IF poly_geom IS NOT NULL AND NOT public.ST_IsEmpty(poly_geom) THEN
        NEW."boundary_geom" := public.ST_SetSRID(poly_geom, 4326);
        NEW."center_geom" := public.ST_SetSRID(public.ST_PointOnSurface(NEW."boundary_geom"), 4326);
      ELSE
        NEW."boundary_geom" := NULL;
        NEW."center_geom" := NULL;
      END IF;
    ELSE
      NEW."boundary_geom" := NULL;
      NEW."center_geom" := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 5. Attach triggers to vehicle_locations, telemetry_events, and geofences
DROP TRIGGER IF EXISTS "trg_vehicle_locations_sync_geom" ON "vehicle_locations";
CREATE TRIGGER "trg_vehicle_locations_sync_geom"
  BEFORE INSERT OR UPDATE OF "latitude", "longitude"
  ON "vehicle_locations"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."fn_sync_lat_lng_point_geom"();

DROP TRIGGER IF EXISTS "trg_telemetry_events_sync_geom" ON "telemetry_events";
CREATE TRIGGER "trg_telemetry_events_sync_geom"
  BEFORE INSERT OR UPDATE OF "latitude", "longitude"
  ON "telemetry_events"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."fn_sync_lat_lng_point_geom"();

DROP TRIGGER IF EXISTS "trg_geofences_sync_geom" ON "geofences";
CREATE TRIGGER "trg_geofences_sync_geom"
  BEFORE INSERT OR UPDATE OF "shape_type", "center_lat", "center_lng", "radius_meters", "polygon_json"
  ON "geofences"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."fn_sync_geofence_geom"();

-- 6. Backfill any existing rows through no-op assignment so triggers populate geometries cleanly
UPDATE "vehicle_locations"
SET "latitude" = "latitude"
WHERE "geom" IS NULL;

UPDATE "telemetry_events"
SET "latitude" = "latitude"
WHERE "geom" IS NULL;

UPDATE "geofences"
SET "shape_type" = "shape_type"
WHERE "boundary_geom" IS NULL;

-- 7. Create GiST spatial indexes for viewport bounding-box, geodesic proximity, and geofence containment queries
CREATE INDEX IF NOT EXISTS "vehicle_locations_geom_gist_idx"
  ON "vehicle_locations" USING GIST ("geom");

CREATE INDEX IF NOT EXISTS "vehicle_locations_geog_gist_idx"
  ON "vehicle_locations" USING GIST ((("geom")::public.geography));

CREATE INDEX IF NOT EXISTS "telemetry_events_geom_gist_idx"
  ON "telemetry_events" USING GIST ("geom");

CREATE INDEX IF NOT EXISTS "geofences_boundary_geom_gist_idx"
  ON "geofences" USING GIST ("boundary_geom");

CREATE INDEX IF NOT EXISTS "geofences_center_geom_gist_idx"
  ON "geofences" USING GIST ("center_geom");
