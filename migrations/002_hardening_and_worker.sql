-- BhoomiProof migration 002: integrity guards and worker support (additive to the blueprint schema).

-- Enumerated-value guards so a bad write can never put an unknown status on a plot.
ALTER TABLE users
    ADD CONSTRAINT chk_users_role CHECK (role IN ('OWNER', 'BROKER', 'BUYER', 'ADMIN')),
    ADD CONSTRAINT chk_users_lang CHECK (preferred_lang IN ('en', 'kn'));

ALTER TABLE plot_verifications
    ADD CONSTRAINT chk_capture_mode CHECK (capture_mode IN ('SINGLE_POINT', 'PERIMETER_WALK')),
    ADD CONSTRAINT chk_boundary_lock_status CHECK (boundary_lock_status IN (
        'LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA',
        'BLOCKED_ENCROACHMENT', 'EDGE_AMBIGUOUS_PIN')),
    -- 'FAILED' is added to the blueprint's three values: a source that fails permanently
    -- (e.g. survey not found on Bhoomi, or the 48h retry window expired) must not look "in progress".
    ADD CONSTRAINT chk_overall_sync_status CHECK (overall_sync_status IN (
        'IN_PROGRESS', 'COMPLETE', 'PARTIAL_RETRYING', 'FAILED')),
    ADD CONSTRAINT chk_source_statuses CHECK (
        dishaank_status IN ('QUEUED', 'VERIFIED', 'QUEUED_SERVER_BUSY', 'NOT_FOUND', 'FAILED') AND
        bhoomi_status   IN ('QUEUED', 'VERIFIED', 'QUEUED_SERVER_BUSY', 'NOT_FOUND', 'FAILED') AND
        kaveri_status   IN ('QUEUED', 'VERIFIED', 'QUEUED_SERVER_BUSY', 'NOT_FOUND', 'FAILED') AND
        isro_status     IN ('QUEUED', 'VERIFIED', 'QUEUED_SERVER_BUSY', 'NOT_FOUND', 'FAILED')),
    ADD CONSTRAINT chk_soil_moisture CHECK (soil_moisture_score IS NULL OR soil_moisture_score BETWEEN 0 AND 100),
    ADD CONSTRAINT chk_snapshot_version CHECK (snapshot_version >= 1);

-- Extra audit columns (kept separate from the public-safe flags).
ALTER TABLE plot_verifications
    ADD COLUMN area_variance_pct NUMERIC(8, 2),
    ADD COLUMN rtc_area_sqm NUMERIC(12, 2),
    ADD COLUMN is_unphodied_hissa BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN kgis_audit JSONB,
    ADD COLUMN gps_area_sqm NUMERIC(12, 2);

CREATE INDEX idx_plot_owner ON plot_verifications (owner_user_id);
CREATE INDEX idx_plot_walked_geom ON plot_verifications USING GIST (walked_gps_geom);

ALTER TABLE ingestion_jobs
    ADD CONSTRAINT chk_job_source CHECK (source_name IN ('DISHAANK', 'BHOOMI', 'KAVERI', 'ISRO_VEDAS')),
    ADD CONSTRAINT chk_job_status CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED_FINAL')),
    ADD COLUMN snapshot_version INT NOT NULL DEFAULT 1,
    ADD COLUMN locked_by VARCHAR(64),
    ADD COLUMN locked_at TIMESTAMPTZ,
    ADD COLUMN last_http_status SMALLINT;

-- One live job per (plot, source) at a time.
CREATE UNIQUE INDEX uq_ingestion_jobs_active
    ON ingestion_jobs (plot_id, source_name)
    WHERE status IN ('PENDING', 'RUNNING');
CREATE INDEX idx_ingestion_jobs_running ON ingestion_jobs (locked_at) WHERE status = 'RUNNING';
CREATE INDEX idx_ingestion_jobs_plot ON ingestion_jobs (plot_id);

ALTER TABLE listing_passes
    ADD CONSTRAINT chk_pass_status CHECK (status IN ('PENDING_PAYMENT', 'ACTIVE', 'EXPIRED', 'DISPUTE_HOLD', 'REVOKED')),
    ADD CONSTRAINT chk_refresh_credits CHECK (refresh_credits_remaining >= 0);

-- Snapshot history is append-only: block UPDATE/DELETE so point-in-time records can't be rewritten.
CREATE OR REPLACE FUNCTION forbid_snapshot_history_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'plot_snapshot_history is immutable (% blocked)', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_snapshot_history_immutable
    BEFORE UPDATE OR DELETE ON plot_snapshot_history
    FOR EACH ROW EXECUTE FUNCTION forbid_snapshot_history_mutation();
