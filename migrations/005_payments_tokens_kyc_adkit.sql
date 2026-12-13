-- BhoomiProof migration 005 (Milestone 2): Razorpay orders + webhooks, verification tokens,
-- DigiLocker owner match and the async ad-kit renderer.

-- The blueprint mints short_code on payment.captured, so a PENDING_PAYMENT pass has none yet.
-- UNIQUE still holds; an ACTIVE (or later) pass must always have one.
ALTER TABLE listing_passes ALTER COLUMN short_code DROP NOT NULL;
ALTER TABLE listing_passes DROP CONSTRAINT chk_pass_status;
ALTER TABLE listing_passes
    ADD CONSTRAINT chk_pass_status CHECK (status IN (
        'PENDING_PAYMENT', 'PAYMENT_FAILED', 'ACTIVE', 'EXPIRED', 'DISPUTE_HOLD', 'REVOKED')),
    ADD CONSTRAINT chk_pass_short_code CHECK (status IN ('PENDING_PAYMENT', 'PAYMENT_FAILED') OR short_code IS NOT NULL),
    ADD CONSTRAINT chk_pass_short_code_format CHECK (short_code IS NULL OR short_code ~ '^[0-9A-Za-z]{8}$'),
    ADD COLUMN jwt_kid VARCHAR(64),
    ADD COLUMN snapshot_version INT,
    ADD COLUMN snapshot_sha256 VARCHAR(64),
    ADD COLUMN ad_kit_status VARCHAR(20) NOT NULL DEFAULT 'NONE',
    ADD COLUMN ad_kit_snapshot_version INT,
    ADD COLUMN activated_at TIMESTAMPTZ,
    ADD COLUMN revoked_reason VARCHAR(40),
    ADD CONSTRAINT chk_ad_kit_status CHECK (ad_kit_status IN ('NONE', 'QUEUED', 'RENDERED', 'FAILED'));

CREATE INDEX idx_listing_passes_plot ON listing_passes (plot_id, status);
CREATE INDEX idx_listing_passes_expiry ON listing_passes (expires_at) WHERE status = 'ACTIVE';
-- At most one live (pending or active) Verified Listing Pass per plot.
CREATE UNIQUE INDEX uq_listing_passes_live
    ON listing_passes (plot_id) WHERE status IN ('PENDING_PAYMENT', 'ACTIVE', 'DISPUTE_HOLD');

-- Every Razorpay order we create (passes and the ₹99 refresh add-on).
CREATE TABLE payment_orders (
    order_row_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    razorpay_order_id VARCHAR(64) UNIQUE NOT NULL,
    user_id UUID NOT NULL REFERENCES users(user_id),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    tier_code VARCHAR(30) NOT NULL,
    amount_paise INT NOT NULL CHECK (amount_paise > 0),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    status VARCHAR(20) NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'PAID', 'FAILED', 'REFUNDED')),
    razorpay_payment_id VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_payment_orders_pass ON payment_orders (pass_id);

-- Webhook deduplication by razorpay_event_id (x-razorpay-event-id).
CREATE TABLE razorpay_webhook_events (
    razorpay_event_id VARCHAR(64) PRIMARY KEY,
    event_type VARCHAR(40) NOT NULL,
    outcome VARCHAR(40) NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Async Instagram ad-kit renders (claimed with FOR UPDATE SKIP LOCKED).
CREATE TABLE render_jobs (
    job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    snapshot_version INT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED_FINAL')),
    attempt_count SMALLINT NOT NULL DEFAULT 0,
    max_attempts SMALLINT NOT NULL DEFAULT 5,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_render_jobs_active ON render_jobs (pass_id) WHERE status IN ('PENDING', 'RUNNING');
CREATE INDEX idx_render_jobs_poll ON render_jobs (status, next_retry_at) WHERE status = 'PENDING';

-- DigiLocker / MeriPehchaan owner match audit. Raw e-KYC XML is never stored (DPDP data
-- minimisation): only a salted hash of the name, the best score and the decision.
CREATE TABLE kyc_verifications (
    kyc_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    user_id UUID NOT NULL REFERENCES users(user_id),
    provider VARCHAR(20) NOT NULL DEFAULT 'DIGILOCKER',
    kyc_name_sha256 VARCHAR(64) NOT NULL,
    best_score NUMERIC(5, 4) NOT NULL,
    matched_khatedar_index SMALLINT,
    matched BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_kyc_plot ON kyc_verifications (plot_id);
