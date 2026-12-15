# Karnataka land-record data acquisition: phased plan

Decided by the product owner on 15-Dec-2026. This supersedes any assumption in the blueprint that
BhoomiProof reads Bhoomi / Kaveri directly at launch.

## Phases

| Path | What it is | When | Verification source label |
| --- | --- | --- | --- |
| **A** | Seller uploads official, digitally signed PDFs | V1 launch | `OFFICIAL_SIGNED_PDF` |
| **B** | Commercial API aggregators (Surepass, Setu, Signzy, ...) | V1 launch | `LIVE_GOVT_API` (with `aggregator` recorded for audit) |
| **C** | Direct API Setu `landrecordskar` + KSRSAC | After launch, once Revenue Dept access is approved | `LIVE_GOVT_API` |

All three sit behind the same `KarnatakaBhoomiProvider` (`LandRecordProvider`) interface and return
the same normalised record JSON, so the snapshot, PTCL / Grant / Stay-Order / Lien keyword engine,
area-variance check, payment gate, verification JWT and ad kit don't change when the path changes.
Path C replaces Path B per source to drop the per-call cost to ₹0. Both are config switches, not
code changes in the rule engine.

## Path A: `POST /api/v1/plots/{plot_id}/upload-official-docs` (Milestone 3 or 4)

Three PDFs are required:

1. **Current-year Bhoomi i-RTC (Pahani)**
2. **Bhoomi Mutation Register (MR) extract** covering at least 15 years (or the full digitised history
   since about 2002)
3. **Kaveri 2.0 Encumbrance Certificate (Form 15 / Form 16)** covering at least 15 years. 30 years
   earns the enhanced `30_YR_EC` badge.

Rejected:

- scanned photos and image-only PDFs (no native text layer)
- "Print-to-PDF" copies without an embedded digital signature
- signatures that do not validate, or whose signer is not the issuing department's certificate

Checks:

- District, taluk, village and survey/hissa in each PDF must match the Dishaank-locked plot
- the RTC must be from the current year; MR and EC must cover the required periods
- extracted fields are normalised into the standard record JSON and go through the same rule engine
- PDFs are stored encrypted with a SHA-256 in the snapshot; owner names stay out of every public
  response, as today

Open implementation questions (to settle when we build it): which signer certificates to trust
(Karnataka Revenue / Kaveri issuing CAs), and how to handle a partially valid upload (e.g. RTC
valid, EC only 12 years).
