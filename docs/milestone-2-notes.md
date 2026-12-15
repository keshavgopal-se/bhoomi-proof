# Milestone 2 — notes, decisions and UAT walkthrough

Scope (blueprint §Milestone 2): Payment Gate Guards, Razorpay order + HMAC webhook, Base62
`short_code` + ES256 verification JWT, DigiLocker bilingual name matcher, and the Noto Sans
Kannada + English 4:5 Feed / 9:16 Story PNG ad kit with QR codes. The public `/v/{short_code}` web
page and the Playwright suite are Milestone 3, so this milestone has no browser surface to E2E-test.

## Decisions and deviations from the blueprint

Approved by the product owner on 15-Dec-2026: items 1, 2, 4 and 6 as written (exact GST to the
paisa so invoice lines match GSTR-1; short code minted on capture; refunds revoke; broker and
buyer tiers deferred). Offline mocks and Playwright starting in Milestone 3 are also approved. The
data-source roadmap (signed PDF upload + aggregators first, direct API Setu later) is in
[`data-acquisition-plan.md`](data-acquisition-plan.md).

1. **Pricing is computed, not hard-coded.** Each tier is the blueprint's GST-exclusive base price plus
   18% GST, rounded to the paisa: ₹799 → ₹942.82 (94,282 paise), ₹1,299 → ₹1,532.82, ₹99 add-on →
   ₹116.82. Kept exact to the paisa so GST invoice line items reconcile with GSTR-1.
2. **What `/passes/order` sells now:** `SINGLE_45D`, `SINGLE_90D` and `REFRESH_ADDON`.
   `BROKER_10_30D` (10 listing slots) and `BUYER_DEEPDIVE` need their own flows, so they return
   `422 TIER_NOT_AVAILABLE` for now.
3. **Payment Gate Guards** (all must pass, else `422 PAYMENT_GATE_BLOCKED` with every failing reason):
   Karnataka only (`LandRecordProvider.assertPassPurchasable`, `422 STATE_NOT_SUPPORTED`), boundary
   `LOCKED_ALIGNED` / `LOCKED_SINGLE_POINT` / `PARTIAL_UNPHODIED_HISSA`, all four govt sources
   `COMPLETE`, RTC/map area variance ≤ 20% (your Milestone 1 decision), and DPDP consent recorded.
   Consent can be given at submit (`dpdp_consent: true`) or later via `POST /plots/{id}/consent`.
4. **`short_code` is minted on payment capture**, not at order time, so unpaid orders never reserve
   or leak a public code. A pending pass has `short_code = NULL` (a DB check requires one from
   `ACTIVE` onwards). Codes are 8 Base62 chars from the CSPRNG with rejection sampling; a collision
   retries inside a savepoint.
5. **Webhook safety:** HMAC-SHA256 over the exact raw bytes with a constant-time compare; dedupe on
   `X-Razorpay-Event-Id` in the same transaction that applies the event; amount and currency must
   match the order; a capture for a superseded order, or while another pass is live, is recorded as
   `NEEDS_REFUND` for an admin instead of activating anything.
6. **Refunds:** a full `refund.processed` revokes the pass (`REVOKED`, reason `REFUNDED`), which will
   make the public page show it as no longer valid in Milestone 3. A partial refund is only noted. A
   refunded add-on takes its 2 credits back.
7. **The JWT is bound to the snapshot.** Claims carry `snapshot_version` and `snapshot_sha256`;
   `jti = {pass_id}:{token_version}`. When a refresh (or KYC) seals a newer snapshot, the pass JWT is
   re-signed with `token_version + 1` and the ad kit re-renders. The `short_code`, and so every QR
   code already posted on Instagram, stays the same.
8. **Keys:** production must supply `VERIFICATION_JWT_PRIVATE_KEY_PEM` (P-256). In dev a key is
   generated once into `.keys/` (gitignored, mode 0600). The public key is at
   `/.well-known/jwks.json`.
9. **DigiLocker:** mock adapter only (no sandbox credentials yet). OAuth `state` is a 10-minute HS256
   token bound to the user and plot, signed with a key derived separately from session tokens. The
   raw e-Aadhaar XML is dropped immediately; we store only a salted name hash, the score and the
   decision. Matching transliterates the Kannada RTC name to Latin, folds common spelling variants
   (aa/a, ee/i, ou/ow, sh/s, doubled letters, `-aiah`/`-ayya`), drops initials, honorifics and the
   `bin` / `S/O` / `ಕೋಂ` relation, then needs Jaro-Winkler ≥ 0.85 against any Khatedar. The
   father/husband name is scored for audit but does not decide the match.
10. **KYC reseals the snapshot.** "Owner-Verified (DigiLocker)" is part of the sealed public summary,
    so verifying a COMPLETE plot creates a new snapshot version (govt data unchanged).
11. **Ad kit:** rendered server-side with Skia (`@napi-rs/canvas`), whose HarfBuzz shaping renders
    Kannada conjuncts correctly; fonts are bundled from npm (OFL), so the server never depends on
    system fonts. The ad shows village / taluk / district only (no survey number, no owner names),
    every warning truthfully (area variance, PTCL, EC, landlocked, eco-buffer), the capture mode, the
    IST timestamp, proof id, the full bilingual disclaimer and the non-government notice. Stories keep
    content out of Instagram's top 220 px and bottom 250 px.
12. **Storage:** PNGs go to local disk (`storage/cdn`, gitignored) and are served at `/cdn/...`
    with path-traversal checks. An S3/CloudFront adapter slots into the same interface later.
13. **Render worker:** separate `render_jobs` queue (SKIP LOCKED, 5 attempts, 30 s → 30 min
    backoff). It also expires passes past `expires_at`. It runs inside `npm run dev` and
    `npm run worker`.

## UAT walkthrough

### 0. Start everything

```bash
cd ~/Projects/bhoomi-proof
docker compose up -d --wait
npm install
npm run db:setup
```

Add the Milestone 2 variables to your `.env` if they're missing (copy the block from `.env.example`;
`RAZORPAY_WEBHOOK_SECRET` must be at least 16 characters).

### 1. Automated suite

```bash
npm run typecheck
npm test
```

Expect `214 passed`. New files: `tests/unit/payments.test.ts`, `verificationJwt.test.ts`,
`kycNameMatch.test.ts`, `adkitRenderer.test.ts`, `tests/integration/passes.test.ts`,
`kycAndAdKit.test.ts`.

### 2–7. Scripted walkthrough

In one terminal:

```bash
npm run dev
```

In another:

```bash
npm run uat:m2
```

Every line should say `PASS`. What each block shows:

| Block | Blueprint checklist item | What to look for |
| --- | --- | --- |
| M2-UAT 1 | #2 order rejected while queued / encroaching / edge pin | `422` with `SYNC_NOT_COMPLETE`, `DPDP_CONSENT_MISSING`, `BOUNDARY_BLOCKED_ENCROACHMENT`, `BOUNDARY_EDGE_AMBIGUOUS_PIN`, `AREA_VARIANCE_ABOVE_20_PCT` |
| M2-UAT 2 | #3 webhook | ₹942.82 order; forged signature `400`; ₹1 capture `AMOUNT_MISMATCH`; real capture `PASS_ACTIVATED`; replay `DUPLICATE` |
| M2-UAT 3 | #3 short_code + JWT | 8-char code, `https://bhoomiproof.in/v/{code}`, JWT verified against `/.well-known/jwks.json`, tampered JWT rejected |
| M2-UAT 4 | DigiLocker | "Ravi Kumar" not matched (~0.57); "Manjunath S, S/O Siddappa" matched (1.0) against `ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ` |
| M2-UAT 5 | #4 ad kit | four PNGs saved to `uat/adkit/` |
| M2-UAT 6 | refresh | same `short_code`, `token_version` +1, ad kit re-rendered for the new version |
| M2-UAT 7 | refund | pass `REVOKED` |

### 4 (by eye). Open the ad kit

```bash
open uat/adkit
```

For the newest `*-feed_kn.png` and `*-story_kn.png` check:

- Kannada conjuncts are joined, not broken into a letter + `್`: e.g. `ಸ್ಕ್ಯಾನ್`, `ದೃಢಪಟ್ಟಿದೆ`,
  `ಸಂಪರ್ಕ`, `ಮಣ್ಣಿನ`, `ಸ್ವತಂತ್ರ` in the disclaimer.
- Scan each QR with your phone camera: it opens `https://bhoomiproof.in/v/{code}?src=ig_feed` (Feed)
  or `?src=ig_story` (Story). The page itself arrives in Milestone 3, so a 404 there is expected.
- Feed is 1080×1350 (4:5), Story is 1080×1920 (9:16) with the "Tap Link Sticker Below…" bar above
  the bottom Instagram UI zone.
- No survey number or owner name anywhere; the disclaimer and non-government notice are present.

### Optional: drive it by hand with curl

```bash
export API=http://localhost:8080
OWNER=$(curl -s -X POST $API/api/v1/dev/login -H 'content-type: application/json' -d '{"phone_e164":"+919900000021","role":"OWNER"}' | jq -r .token)
ADMIN=$(curl -s -X POST $API/api/v1/dev/login -H 'content-type: application/json' -d '{"phone_e164":"+919900000002","role":"ADMIN"}' | jq -r .token)
npm run uat -- fixtures   # writes uat/3_perimeter_walk_483_2_clean.json etc.
PLOT=$(curl -s -X POST $API/api/v1/plots/submit -H "authorization: Bearer $OWNER" -H 'content-type: application/json' -d @uat/3_perimeter_walk_483_2_clean.json | jq -r .plot_id)
curl -s -X POST $API/api/v1/dev/jobs/run-now -H "authorization: Bearer $ADMIN" > /dev/null
curl -s -X POST $API/api/v1/passes/order -H "authorization: Bearer $OWNER" -H 'content-type: application/json' -d "{\"plot_id\":\"$PLOT\",\"tier_code\":\"SINGLE_45D\"}" | tee /tmp/order.json
ORDER=$(jq -r .razorpay_order_id /tmp/order.json); PASS=$(jq -r .pass_id /tmp/order.json)
curl -s -X POST $API/api/v1/dev/razorpay/simulate -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' -d "{\"event\":\"payment.captured\",\"razorpay_order_id\":\"$ORDER\"}"
curl -s -X POST $API/api/v1/dev/adkit/run-now -H "authorization: Bearer $ADMIN"
curl -s $API/api/v1/passes/$PASS -H "authorization: Bearer $OWNER" | jq
```

The `simulate` endpoint signs the webhook with your `RAZORPAY_WEBHOOK_SECRET` exactly as Razorpay
would and posts it to `/api/v1/webhooks/razorpay`.

## Before production (not in this milestone)

- Real Razorpay test keys (`RAZORPAY_MODE=live`, key id/secret, webhook secret from the dashboard).
- DigiLocker / MeriPehchaan sandbox credentials and the real redirect flow.
- A KMS- or secret-manager-held P-256 key, with a second `kid` in JWKS for rotation.
- S3/CloudFront storage adapter for the ad kit.
