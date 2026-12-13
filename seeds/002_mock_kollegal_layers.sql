-- BhoomiProof seed 002: MOCK Dishaank cadastral + K-GIS layers around Kollegal
-- (Chamarajanagar district). All shapes are synthetic test fixtures laid out in metres
-- on EPSG:32643 (UTM 43N) relative to a local origin at lng 77.1050, lat 12.1500.
--
--   Survey 486 (x 220..300, y 0..80) sits between 484 and 512: RTC extent ~21% off -> pass blocked.
--
--   y (m, north)
--   160 +-----------------------------------+
--       |            Survey 485             |          512 (parent only, x 300..420, y 0..120)
--    80 +-----------+-----------+-----------+          RTC lists Hissa 1/2/3 -> un-phodied
--       |  483/1    |  483/2    |   484     |
--     0 +-----------+-----------+-----------+  x (m, east)
--     -2 ====== Village road (K-GIS, x -250..250) ======
--   -60 +-----------+-----------+   Lake (x 120..200, y -160..-90, 30m buffer)
--       |  601      |  602      |
--  -150 +-----------+-----------+
--      -100         0          100         220

-- Helpers (also used by the test suite and the UAT script to turn metre offsets into WGS84).
CREATE OR REPLACE FUNCTION bp_mock_origin_utm() RETURNS GEOMETRY AS $$
    SELECT ST_Transform(ST_SetSRID(ST_MakePoint(77.1050, 12.1500), 4326), 32643);
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION bp_mock_local_point(dx DOUBLE PRECISION, dy DOUBLE PRECISION)
RETURNS GEOMETRY AS $$
    SELECT ST_Transform(ST_Translate(bp_mock_origin_utm(), dx, dy), 4326);
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION bp_mock_local_rect(x1 DOUBLE PRECISION, y1 DOUBLE PRECISION,
                                              x2 DOUBLE PRECISION, y2 DOUBLE PRECISION)
RETURNS GEOMETRY AS $$
    SELECT ST_Transform(
        ST_Translate(ST_MakeEnvelope(x1, y1, x2, y2, 32643),
                     ST_X(bp_mock_origin_utm()), ST_Y(bp_mock_origin_utm())),
        4326);
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION bp_mock_local_line(x1 DOUBLE PRECISION, y1 DOUBLE PRECISION,
                                              x2 DOUBLE PRECISION, y2 DOUBLE PRECISION)
RETURNS GEOMETRY AS $$
    SELECT ST_Transform(
        ST_SetSRID(ST_MakeLine(
            ST_MakePoint(ST_X(bp_mock_origin_utm()) + x1, ST_Y(bp_mock_origin_utm()) + y1),
            ST_MakePoint(ST_X(bp_mock_origin_utm()) + x2, ST_Y(bp_mock_origin_utm()) + y2)), 32643),
        4326);
$$ LANGUAGE sql IMMUTABLE;

DELETE FROM cadastral_parcels WHERE source_version = 'MOCK-2026-12';
DELETE FROM kgis_roads WHERE name LIKE 'MOCK %';
DELETE FROM kgis_eco_features WHERE name LIKE 'MOCK %';

INSERT INTO cadastral_parcels
    (district, district_kn, taluk, taluk_kn, hobli, hobli_kn, village, village_kn,
     survey_number, hissa_number, geom)
SELECT 'Chamarajanagar', 'ಚಾಮರಾಜನಗರ', 'Kollegal', 'ಕೊಳ್ಳೇಗಾಲ', 'Kasaba', 'ಕಸಬಾ',
       'Kollegal', 'ಕೊಳ್ಳೇಗಾಲ', s.survey, s.hissa, bp_mock_local_rect(s.x1, s.y1, s.x2, s.y2)
FROM (VALUES
    ('483', '1',  -100.0,    0.0,    0.0,   80.0),
    ('483', '2',     0.0,    0.0,  100.0,   80.0),
    ('484', NULL,  100.0,    0.0,  220.0,   80.0),
    ('485', NULL,    0.0,   80.0,  220.0,  160.0),
    ('486', NULL,  220.0,    0.0,  300.0,   80.0),
    ('512', NULL,  300.0,    0.0,  420.0,  120.0),
    ('601', NULL, -100.0, -150.0,    0.0,  -60.0),
    ('602', NULL,    0.0, -150.0,  100.0,  -60.0)
) AS s(survey, hissa, x1, y1, x2, y2);

INSERT INTO kgis_roads (road_class, name, name_kn, is_gazetted, geom) VALUES
    ('VILLAGE_ROAD', 'MOCK Kollegal - Mudigundam Village Road', 'ಕೊಳ್ಳೇಗಾಲ - ಮುಡಿಗುಂಡಂ ಗ್ರಾಮ ರಸ್ತೆ', TRUE,
        bp_mock_local_line(-250, -2, 250, -2)),
    ('CART_TRACK', 'MOCK Bandidaari cart track', 'ಬಂಡಿದಾರಿ', TRUE,
        bp_mock_local_line(-600, 400, -600, 900));

INSERT INTO kgis_eco_features (feature_type, name, name_kn, buffer_m, geom) VALUES
    ('LAKE', 'MOCK Chikkakere', 'ಚಿಕ್ಕಕೆರೆ', 30.0, bp_mock_local_rect(120, -160, 200, -90)),
    ('RAJAKALUVE', 'MOCK Rajakaluve', 'ರಾಜಕಾಲುವೆ', 50.0, bp_mock_local_line(700, -300, 700, 300)),
    ('STATE_FOREST', 'MOCK MM Hills reserve edge', 'ಮಲೆ ಮಹದೇಶ್ವರ ಬೆಟ್ಟ ಅರಣ್ಯ', 50.0,
        bp_mock_local_rect(1000, -500, 1500, 500));
