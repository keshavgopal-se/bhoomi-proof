-- BhoomiProof migration 004: validate_plot_capture() (blueprint section 5.1).
--
-- Signature and return shape are exactly as specified. Three defects in the blueprint
-- draft are fixed here (each one is covered by an integration test):
--   1. SINGLE_POINT: a pin OUTSIDE the official polygon but within 5m of its edge fell through
--      to LOCKED_SINGLE_POINT, because the edge guard also required ST_Contains(official, pin).
--      Section 5 says any pin < 5.0m from the boundary is EDGE_AMBIGUOUS_PIN, so the guard
--      now applies on both sides of the edge.
--   2. PERIMETER_WALK: a zero-area / NULL walk made (encroachment / NULL) evaluate to NULL,
--      so the BLOCKED test was skipped and the walk returned LOCKED_ALIGNED. It now raises.
--   3. Unknown capture modes silently ran the perimeter path. They now raise.
CREATE OR REPLACE FUNCTION validate_plot_capture(
    p_capture_mode VARCHAR,
    p_official_geom GEOMETRY,
    p_walked_geom GEOMETRY,
    p_pin_point GEOMETRY,
    p_rtc_area_sqm NUMERIC,
    p_is_unphodied_hissa BOOLEAN
) RETURNS TABLE (
    lock_status VARCHAR,
    overlap_ratio NUMERIC,
    encroachment_sqm NUMERIC,
    area_variance_pct NUMERIC
) AS $$
DECLARE
    v_official_utm GEOMETRY;
    v_official_area NUMERIC;
    v_variance NUMERIC;
    v_pin_utm GEOMETRY;
    v_dist_to_edge NUMERIC;
    v_walked_utm GEOMETRY;
    v_buffered_official GEOMETRY;
    v_walked_area NUMERIC;
    v_intersection_area NUMERIC;
    v_encroachment NUMERIC;
    v_overlap NUMERIC;
BEGIN
    IF p_capture_mode IS NULL OR p_capture_mode NOT IN ('SINGLE_POINT', 'PERIMETER_WALK') THEN
        RAISE EXCEPTION 'INVALID_CAPTURE_MODE: %', p_capture_mode USING ERRCODE = '22023';
    END IF;
    IF p_official_geom IS NULL OR ST_IsEmpty(p_official_geom) THEN
        RAISE EXCEPTION 'OFFICIAL_GEOM_REQUIRED' USING ERRCODE = '22023';
    END IF;

    v_official_utm  := ST_Transform(p_official_geom, 32643);
    v_official_area := NULLIF(ST_Area(v_official_utm), 0);
    v_variance      := ROUND((ABS(v_official_area - p_rtc_area_sqm) / NULLIF(p_rtc_area_sqm, 0) * 100)::numeric, 2);

    IF p_capture_mode = 'SINGLE_POINT' THEN
        IF p_pin_point IS NULL OR ST_IsEmpty(p_pin_point) THEN
            RAISE EXCEPTION 'PIN_POINT_REQUIRED' USING ERRCODE = '22023';
        END IF;
        v_pin_utm := ST_Transform(p_pin_point, 32643);

        -- Pin is nowhere near this survey: cannot be locked to it.
        IF NOT ST_Contains(ST_Buffer(v_official_utm, 5.0), v_pin_utm) THEN
            RETURN QUERY SELECT 'EDGE_AMBIGUOUS_PIN'::VARCHAR, 0.0000::NUMERIC, 0.00::NUMERIC, v_variance;
            RETURN;
        END IF;

        -- 5.0m Boundary Edge Guard (both sides of the edge; GPS drift could flip survey numbers).
        v_dist_to_edge := ST_Distance(ST_Boundary(v_official_utm), v_pin_utm);
        IF v_dist_to_edge < 5.0 THEN
            RETURN QUERY SELECT 'EDGE_AMBIGUOUS_PIN'::VARCHAR,
                (CASE WHEN ST_Contains(v_official_utm, v_pin_utm) THEN 1.0000 ELSE 0.0000 END)::NUMERIC,
                0.00::NUMERIC, v_variance;
        ELSIF p_is_unphodied_hissa THEN
            RETURN QUERY SELECT 'PARTIAL_UNPHODIED_HISSA'::VARCHAR, 1.0000::NUMERIC, 0.00::NUMERIC, v_variance;
        ELSE
            RETURN QUERY SELECT 'LOCKED_SINGLE_POINT'::VARCHAR, 1.0000::NUMERIC, 0.00::NUMERIC, v_variance;
        END IF;
        RETURN;
    END IF;

    -- PERIMETER_WALK validation
    IF p_walked_geom IS NULL OR ST_IsEmpty(p_walked_geom) THEN
        RAISE EXCEPTION 'WALKED_GEOM_REQUIRED' USING ERRCODE = '22023';
    END IF;
    v_walked_utm := ST_Transform(p_walked_geom, 32643);
    v_walked_area := NULLIF(ST_Area(v_walked_utm), 0);
    IF v_walked_area IS NULL THEN
        RAISE EXCEPTION 'WALKED_GEOM_ZERO_AREA' USING ERRCODE = '22023';
    END IF;
    v_buffered_official := ST_Buffer(v_official_utm, 5.0);
    v_intersection_area := ST_Area(ST_Intersection(v_walked_utm, v_buffered_official));
    v_encroachment := ST_Area(ST_Difference(v_walked_utm, v_buffered_official));
    v_overlap := ROUND((v_intersection_area / v_walked_area)::numeric, 4);

    IF (v_encroachment / v_walked_area) > 0.10 THEN
        RETURN QUERY SELECT 'BLOCKED_ENCROACHMENT'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    ELSIF p_is_unphodied_hissa THEN
        RETURN QUERY SELECT 'PARTIAL_UNPHODIED_HISSA'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    ELSE
        RETURN QUERY SELECT 'LOCKED_ALIGNED'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    END IF;
END;
$$ LANGUAGE plpgsql STABLE;
