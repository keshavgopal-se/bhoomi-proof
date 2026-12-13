-- BhoomiProof seed 001: Karnataka state boundary for the State Geo-Fence.
--
-- !! MOCK / APPROXIMATE !! This is a hand-simplified ~65-vertex outline of Karnataka
-- (accurate to roughly 5-15 km at the borders). It is good enough to tell Kollegal,
-- Bengaluru or Belagavi apart from Chennai, Coimbatore or Hyderabad, but it is NOT good
-- enough for production plots near the TN / AP / Kerala / Goa / Maharashtra / Telangana borders.
-- Approved for development through Milestones 1-4.
--
-- TODO(prod): swap in the official K-GIS Karnataka state boundary GeoJSON before production.
-- This matters most for border taluks such as Kollegal (TN border), Anekal, Kolar, Belagavi,
-- Bidar and the Kerala / Goa edge.
INSERT INTO state_boundaries (state_code, state_name, source_note, geom)
VALUES (
    'KA',
    'Karnataka',
    'MOCK approximate outline for Milestone 1 - replace with official SoI/K-GIS boundary before launch',
    ST_Multi(ST_SetSRID(ST_GeomFromText('POLYGON((
        74.00 14.90, 74.30 14.40, 74.45 14.00, 74.60 13.40, 74.75 12.80,
        75.05 12.62, 75.30 12.48, 75.45 12.25, 75.70 12.05, 75.95 11.93,
        76.20 11.82, 76.45 11.70, 76.58 11.58, 76.85 11.62, 77.10 11.85,
        77.30 11.78, 77.55 11.85, 77.82 12.10, 77.68 12.35, 77.72 12.60,
        77.78 12.78, 78.10 12.82, 78.30 12.85, 78.50 12.95, 78.58 13.25,
        78.40 13.48, 78.20 13.62, 78.00 13.90, 77.80 13.97, 77.62 13.82,
        77.45 13.75, 77.25 13.80, 77.15 13.95, 77.35 14.12, 77.30 14.32,
        77.05 14.30, 76.95 14.45, 77.00 14.80, 77.20 15.10, 77.12 15.45,
        77.35 15.75, 77.62 16.05, 77.60 16.40, 77.45 16.60, 77.45 17.00,
        77.58 17.30, 77.62 17.60, 77.60 18.05, 77.45 18.42, 77.10 18.48,
        76.85 18.25, 76.70 18.00, 76.55 17.70, 76.35 17.55, 76.10 17.38,
        75.90 17.42, 75.55 17.30, 75.30 17.08, 75.05 16.85, 74.70 16.88,
        74.45 16.55, 74.25 16.30, 74.25 15.95, 74.30 15.60, 74.20 15.20,
        74.00 14.90
    ))'), 4326))
)
ON CONFLICT (state_code) DO UPDATE SET geom = EXCLUDED.geom, source_note = EXCLUDED.source_note;
