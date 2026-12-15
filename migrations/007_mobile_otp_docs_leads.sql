-- BhoomiProof migration 007 (Milestone 4): phone OTP login, Path A official signed PDFs,
-- geo-locked site photos, buyer-seller leads + chat, offline field packs, dev dynamic parcels.

-- 1. Phone OTP challenges. Only an HMAC of the code is stored.
CREATE TABLE otp_challenges (
    challenge_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_e164 VARCHAR(15) NOT NULL,
    code_hmac VARCHAR(64) NOT NULL,
    provider VARCHAR(20) NOT NULL,
    attempts SMALLINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_otp_phone ON otp_challenges (phone_e164, created_at DESC);

ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ;

-- 2. Path A: digitally signed official PDFs uploaded by the seller.
CREATE TABLE official_documents (
    doc_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    uploaded_by UUID NOT NULL REFERENCES users(user_id),
    doc_type VARCHAR(20) NOT NULL,
    status VARCHAR(12) NOT NULL,
    reject_code VARCHAR(40),
    reject_detail TEXT,
    file_sha256 VARCHAR(64) NOT NULL,
    byte_size INT NOT NULL,
    storage_key TEXT,
    signer_name VARCHAR(200),
    signer_issuer VARCHAR(200),
    signed_at TIMESTAMPTZ,
    period_from DATE,
    period_to DATE,
    years_covered NUMERIC(5, 1),
    extracted_json JSONB,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_doc_type CHECK (doc_type IN ('RTC', 'MUTATION_REGISTER', 'EC_FORM15', 'EC_FORM16')),
    CONSTRAINT chk_doc_status CHECK (status IN ('ACCEPTED', 'REJECTED'))
);
CREATE INDEX idx_official_docs_plot ON official_documents (plot_id, doc_type, uploaded_at DESC);

ALTER TABLE plot_verifications
    ADD COLUMN records_source VARCHAR(25) NOT NULL DEFAULT 'MOCK_API',
    ADD COLUMN ec_years_covered NUMERIC(5, 1),
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD CONSTRAINT chk_records_source CHECK (records_source IN ('MOCK_API', 'OFFICIAL_SIGNED_PDF', 'LIVE_GOVT_API'));

-- 3. Geo-locked in-app camera photos (table from migration 001, made idempotent for the outbox).
ALTER TABLE plot_media
    ADD COLUMN client_media_uuid UUID UNIQUE,
    ADD COLUMN uploaded_by UUID REFERENCES users(user_id),
    ADD COLUMN accuracy_m NUMERIC(7, 2),
    ADD COLUMN distance_outside_m NUMERIC(9, 2),
    ADD COLUMN sha256 VARCHAR(64),
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX idx_plot_media_plot ON plot_media (plot_id);

-- 4. Buyer -> seller leads, chat and site visits.
CREATE TABLE leads (
    lead_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    buyer_user_id UUID NOT NULL REFERENCES users(user_id),
    seller_user_id UUID NOT NULL REFERENCES users(user_id),
    source VARCHAR(30),
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    site_visit_on DATE,
    site_visit_slot VARCHAR(10),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_message_at TIMESTAMPTZ,
    UNIQUE (pass_id, buyer_user_id),
    CONSTRAINT chk_lead_status CHECK (status IN ('OPEN', 'VISIT_REQUESTED', 'CLOSED')),
    CONSTRAINT chk_visit_slot CHECK (site_visit_slot IS NULL OR site_visit_slot IN ('MORNING', 'AFTERNOON', 'EVENING'))
);
CREATE INDEX idx_leads_seller ON leads (seller_user_id, created_at DESC);
CREATE INDEX idx_leads_buyer ON leads (buyer_user_id, created_at DESC);

CREATE TABLE lead_messages (
    message_id BIGSERIAL PRIMARY KEY,
    lead_id UUID NOT NULL REFERENCES leads(lead_id),
    sender_user_id UUID NOT NULL REFERENCES users(user_id),
    client_message_uuid UUID UNIQUE,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ,
    CONSTRAINT chk_message_len CHECK (char_length(body) BETWEEN 1 AND 1000)
);
CREATE INDEX idx_lead_messages_lead ON lead_messages (lead_id, message_id);

ALTER TABLE verification_events DROP CONSTRAINT IF EXISTS chk_event_type;
ALTER TABLE verification_events ADD CONSTRAINT chk_event_type CHECK (event_type IN (
    'PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_DEEP_LINK', 'LEAD_REQUEST', 'DISPUTE_REPORTED',
    'APP_LISTING_VIEW', 'SITE_VISIT_REQUEST', 'CHAT_MESSAGE'));

-- 5. Offline field packs (built on request, cached by content hash).
CREATE TABLE fieldpacks (
    fieldpack_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind VARCHAR(10) NOT NULL,
    plot_id UUID REFERENCES plot_verifications(plot_id),
    district VARCHAR(60),
    sha256 VARCHAR(64) NOT NULL,
    byte_size INT NOT NULL,
    storage_key TEXT NOT NULL,
    parcel_count INT NOT NULL,
    created_by UUID REFERENCES users(user_id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_fieldpack_kind CHECK (kind IN ('PLOT', 'DISTRICT'))
);

-- 6. Dev-only dynamic parcels (DEV_DYNAMIC_PLOT_FALLBACK): mock Dishaank polygons generated around a
--    live GPS capture where no seeded parcel exists. Tagged so they never mix with real data.
ALTER TABLE cadastral_parcels ADD COLUMN is_dev_dynamic BOOLEAN NOT NULL DEFAULT FALSE;
-- No FK to users: TRUNCATE users CASCADE in tests must not wipe the seeded parcels.
ALTER TABLE cadastral_parcels ADD COLUMN dev_owner_user_id UUID;
