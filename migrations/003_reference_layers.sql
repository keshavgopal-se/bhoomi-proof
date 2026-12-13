-- BhoomiProof migration 003: spatial reference layers used by the State Geo-Fence,
-- the Dishaank cadastral lock and the K-GIS road / eco-buffer audit.
-- In Milestone 1 these are filled with mock data by seeds/; in production they are
-- loaded from the official Survey of India / K-GIS / Dishaank vector layers.

CREATE TABLE state_boundaries (
    state_code VARCHAR(5) PRIMARY KEY,
    state_name VARCHAR(60) NOT NULL,
    source_note TEXT NOT NULL,
    geom GEOMETRY(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX idx_state_boundaries_geom ON state_boundaries USING GIST (geom);

-- Local cache of the Dishaank / K-GIS cadastral vector layer (one row per survey or hissa polygon).
CREATE TABLE cadastral_parcels (
    parcel_id BIGSERIAL PRIMARY KEY,
    state_code VARCHAR(5) NOT NULL DEFAULT 'KA',
    district VARCHAR(60) NOT NULL,
    district_kn VARCHAR(80),
    taluk VARCHAR(60) NOT NULL,
    taluk_kn VARCHAR(80),
    hobli VARCHAR(60) NOT NULL,
    hobli_kn VARCHAR(80),
    village VARCHAR(80) NOT NULL,
    village_kn VARCHAR(100),
    survey_number VARCHAR(30) NOT NULL,
    hissa_number VARCHAR(20),          -- NULL = parent survey polygon (no 11E / Phodi sub-division)
    geom GEOMETRY(Polygon, 4326) NOT NULL,
    source_version VARCHAR(40) NOT NULL DEFAULT 'MOCK-2026-12',
    UNIQUE (village, survey_number, hissa_number)
);
CREATE INDEX idx_cadastral_geom ON cadastral_parcels USING GIST (geom);
CREATE INDEX idx_cadastral_survey ON cadastral_parcels (survey_number, hissa_number);

CREATE TABLE kgis_roads (
    road_id BIGSERIAL PRIMARY KEY,
    road_class VARCHAR(30) NOT NULL,   -- 'NH', 'SH', 'MDR', 'VILLAGE_ROAD', 'CART_TRACK'
    name VARCHAR(120),
    name_kn VARCHAR(160),
    is_gazetted BOOLEAN NOT NULL DEFAULT TRUE,
    geom GEOMETRY(LineString, 4326) NOT NULL
);
CREATE INDEX idx_kgis_roads_geom ON kgis_roads USING GIST (geom);

CREATE TABLE kgis_eco_features (
    feature_id BIGSERIAL PRIMARY KEY,
    feature_type VARCHAR(30) NOT NULL, -- 'LAKE', 'RAJAKALUVE', 'STATE_FOREST'
    name VARCHAR(120),
    name_kn VARCHAR(160),
    buffer_m NUMERIC(6, 1) NOT NULL,   -- 30m lakes, 50m rajakaluve / forest
    geom GEOMETRY(Geometry, 4326) NOT NULL
);
CREATE INDEX idx_kgis_eco_geom ON kgis_eco_features USING GIST (geom);
