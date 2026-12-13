-- BhoomiProof migration 001: core schema, verbatim from blueprint section 8.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users
CREATE TABLE users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_e164 VARCHAR(15) UNIQUE NOT NULL,
    full_name VARCHAR(120),
    role VARCHAR(20) NOT NULL DEFAULT 'OWNER', -- 'OWNER', 'BROKER', 'BUYER', 'ADMIN'
    preferred_lang VARCHAR(5) NOT NULL DEFAULT 'en', -- 'en', 'kn'
    rera_or_gstin VARCHAR(30),
    fcm_token TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Plots & Current Verified Snapshot
CREATE TABLE plot_verifications (
    plot_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_capture_uuid UUID UNIQUE NOT NULL,
    owner_user_id UUID NOT NULL REFERENCES users(user_id),
    state_code VARCHAR(5) NOT NULL DEFAULT 'KA',
    capture_mode VARCHAR(20) NOT NULL DEFAULT 'PERIMETER_WALK', -- 'SINGLE_POINT', 'PERIMETER_WALK'
    district VARCHAR(60) NOT NULL,
    district_kn VARCHAR(80),
    taluk VARCHAR(60) NOT NULL,
    taluk_kn VARCHAR(80),
    hobli VARCHAR(60) NOT NULL,
    hobli_kn VARCHAR(80),
    village VARCHAR(80) NOT NULL,
    village_kn VARCHAR(100),
    survey_number VARCHAR(30) NOT NULL,
    hissa_number VARCHAR(20),

    -- Spatial Geometries (WGS84 storage, transformed to EPSG:32643 for metric math)
    official_cadastral_geom GEOMETRY(Polygon, 4326),
    walked_gps_geom GEOMETRY(Polygon, 4326),
    pin_point_geom GEOMETRY(Point, 4326),
    boundary_lock_status VARCHAR(30) NOT NULL, -- 'LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA', 'BLOCKED_ENCROACHMENT', 'EDGE_AMBIGUOUS_PIN'
    boundary_overlap_ratio NUMERIC(5, 4),
    encroachment_sqm NUMERIC(10, 2),
    overlapping_survey_numbers TEXT[],
    area_guntas NUMERIC(10, 2),

    -- Per-Source Sync Statuses
    overall_sync_status VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS', -- 'IN_PROGRESS', 'COMPLETE', 'PARTIAL_RETRYING'
    dishaank_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    bhoomi_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    kaveri_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    isro_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',

    -- Public-Safe Verification Flags
    rtc_match_flag VARCHAR(20),            -- 'MATCHED', 'MISMATCH', 'PENDING'
    land_classification VARCHAR(40),       -- 'AGRICULTURAL', 'NA_CONVERTED'
    ptcl_grant_flag VARCHAR(25),           -- 'CLEAR', 'HIGH_RISK_GRANT', 'ACTIVE_LIEN_OR_STAY'
    road_access_flag VARCHAR(30),          -- 'DIRECT_ROAD_ACCESS', 'LANDLOCKED_EASEMENT_CHECK'
    distance_to_road_m NUMERIC(8, 1),
    eco_buffer_flag VARCHAR(25),           -- 'CLEAR', 'BUFFER_PROXIMITY_WARNING'
    ec_status VARCHAR(25),                 -- 'CLEAR_HISTORY', 'ENCUMBRANCE_NOTED'
    groundwater_rating VARCHAR(20),        -- 'HIGH', 'MODERATE_HIGH', 'MODERATE', 'LOW'
    soil_moisture_score SMALLINT,          -- 0..100
    owner_kyc_verified BOOLEAN NOT NULL DEFAULT FALSE,

    -- Gated Payloads & Audit
    raw_bhoomi_snapshot JSONB,
    raw_kaveri_ec_summary JSONB,
    isro_vedas_timeseries JSONB,
    snapshot_version INT NOT NULL DEFAULT 1,
    snapshot_sha256 VARCHAR(64),
    dpdp_consent_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_capture_geom CHECK (
        (capture_mode = 'SINGLE_POINT' AND pin_point_geom IS NOT NULL) OR
        (capture_mode = 'PERIMETER_WALK' AND walked_gps_geom IS NOT NULL)
    )
);

-- 3. Immutable Snapshot Audit History (Preserves Point-in-Time Records Across Refreshes)
CREATE TABLE plot_snapshot_history (
    history_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    snapshot_version INT NOT NULL,
    snapshot_sha256 VARCHAR(64) NOT NULL,
    public_summary_json JSONB NOT NULL,
    gated_payload_json JSONB NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    UNIQUE(plot_id, snapshot_version)
);

-- 4. Async Govt Portal Ingestion & Retry Queue
CREATE TABLE ingestion_jobs (
    job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    source_name VARCHAR(20) NOT NULL, -- 'DISHAANK', 'BHOOMI', 'KAVERI', 'ISRO_VEDAS'
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED_FINAL'
    attempt_count SMALLINT NOT NULL DEFAULT 0,
    max_attempts SMALLINT NOT NULL DEFAULT 12,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error_code VARCHAR(50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Geo-Locked Site Photos & Videos
CREATE TABLE plot_media (
    media_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    media_type VARCHAR(10) NOT NULL, -- 'PHOTO', 'VIDEO'
    s3_key TEXT NOT NULL,
    capture_lat NUMERIC(10, 7) NOT NULL,
    capture_lng NUMERIC(10, 7) NOT NULL,
    inside_boundary_verified BOOLEAN NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL
);

-- 6. Paid Listing Passes, Tokens & Ad Kit Assets
CREATE TABLE listing_passes (
    pass_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    purchased_by UUID NOT NULL REFERENCES users(user_id),
    tier_code VARCHAR(30) NOT NULL,
    short_code VARCHAR(12) UNIQUE NOT NULL,
    verification_jwt TEXT,
    token_version INT NOT NULL DEFAULT 1,
    status VARCHAR(25) NOT NULL DEFAULT 'PENDING_PAYMENT', -- 'ACTIVE', 'EXPIRED', 'DISPUTE_HOLD', 'REVOKED'
    amount_paise INT NOT NULL,
    razorpay_order_id VARCHAR(64) UNIQUE,
    razorpay_payment_id VARCHAR(64),
    refresh_credits_remaining SMALLINT NOT NULL DEFAULT 3,
    ig_feed_png_en_url TEXT,
    ig_story_png_en_url TEXT,
    ig_feed_png_kn_url TEXT,
    ig_story_png_kn_url TEXT,
    valid_from TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Public Disputes & Takedown Flags
CREATE TABLE listing_disputes (
    dispute_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    reporter_phone VARCHAR(15),
    reason_code VARCHAR(40) NOT NULL, -- 'COURT_STAY', 'UNAUTHORIZED_BROKER', 'WRONG_BOUNDARY', 'OTHER'
    notes TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN', -- 'OPEN', 'RESOLVED_VALID', 'REVOKED_CONFIRMED'
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Attribution & Lead Conversion Events
CREATE TABLE verification_events (
    event_id BIGSERIAL PRIMARY KEY,
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    event_type VARCHAR(30) NOT NULL, -- 'PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_DEEP_LINK', 'LEAD_REQUEST'
    viewer_user_id UUID REFERENCES users(user_id),
    utm_source VARCHAR(50),
    client_ip_hash VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plot_official_geom ON plot_verifications USING GIST (official_cadastral_geom);
CREATE INDEX idx_ingestion_jobs_poll ON ingestion_jobs (status, next_retry_at) WHERE status = 'PENDING';
CREATE INDEX idx_listing_passes_short_code ON listing_passes (short_code);
