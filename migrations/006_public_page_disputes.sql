-- BhoomiProof migration 006 (Milestone 3): public verification page, disputes and attribution.

-- Disputes filed from the public page. reporter_phone is kept for the admin follow-up only and is
-- never returned by a public endpoint. The reporter's IP is stored only as a salted hash.
ALTER TABLE listing_disputes
    ADD COLUMN reporter_ip_hash VARCHAR(64),
    ADD COLUMN placed_hold BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN resolved_at TIMESTAMPTZ,
    ADD COLUMN resolved_by UUID REFERENCES users(user_id),
    ADD CONSTRAINT chk_dispute_reason CHECK (reason_code IN ('COURT_STAY', 'UNAUTHORIZED_BROKER', 'WRONG_BOUNDARY', 'OTHER')),
    ADD CONSTRAINT chk_dispute_status CHECK (status IN ('OPEN', 'RESOLVED_VALID', 'REVOKED_CONFIRMED')),
    ADD CONSTRAINT chk_dispute_notes_len CHECK (notes IS NULL OR char_length(notes) <= 1000);
CREATE INDEX idx_listing_disputes_pass ON listing_disputes (pass_id, status);
CREATE INDEX idx_listing_disputes_open ON listing_disputes (created_at) WHERE status = 'OPEN';

-- When a pass went on hold, so an admin can see how long a listing has been down.
ALTER TABLE listing_passes ADD COLUMN hold_started_at TIMESTAMPTZ;

ALTER TABLE verification_events
    ADD CONSTRAINT chk_event_type CHECK (event_type IN ('PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_DEEP_LINK', 'LEAD_REQUEST', 'DISPUTE_REPORTED'));
CREATE INDEX idx_verification_events_pass ON verification_events (pass_id, event_type, created_at);
