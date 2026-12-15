/**
 * Writes sample "official" PDFs for UAT of Path A (POST /api/v1/plots/{plot_id}/upload-official-docs):
 *
 *   npm run docs:fixtures            # -> uat/official-docs/*.pdf
 *
 * They are DEV TEST FIXTURES for Sy. 483/2 Kollegal, signed by the local "BhoomiProof DEV Document CA -
 * NOT GOVT" (trusted only when NODE_ENV is not production). They are not government documents.
 */
import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { ensureDevDocSigner, rogueSignerP12, signedPdf, unsignedPdf } from '../officialDocs/devSigner.js';
import { ecFixture, mutationRegisterFixture, rtcFixture } from '../officialDocs/fixtures.js';

const config = loadConfig();
const out = path.resolve('uat/official-docs');
await mkdir(out, { recursive: true });
const { p12 } = ensureDevDocSigner(config.devKeyDir);
const now = new Date();
const sign = (f: { title: string; lines: string[] }, key = p12) => signedPdf(f.title, f.lines, key);

const valid = await sign(rtcFixture(now));
const edited = Buffer.from(valid);
edited[edited.indexOf('Kollegal')] = 0x4c; // one byte changed after signing

const files: Record<string, Buffer> = {
  '1-valid-rtc-current-year.pdf': valid,
  '2-valid-mutation-register-16yr.pdf': await sign(mutationRegisterFixture(now)),
  '3-valid-ec-form15-30yr.pdf': await sign(ecFixture(now, { years: 30, active: true })),
  '4-valid-ec-form16-nil-15yr.pdf': await sign(ecFixture(now, { years: 15.2, form: 16 })),
  '5-ptcl-rtc-high-risk.pdf': await sign(rtcFixture(now, { col9: 'P.T.C.L. granted land, not to be alienated' })),
  'x-reject-scan-no-signature.pdf': await unsignedPdf(rtcFixture(now).title, rtcFixture(now).lines),
  'x-reject-edited-after-signing.pdf': edited,
  'x-reject-untrusted-signer.pdf': await sign(rtcFixture(now), rogueSignerP12()),
  'x-reject-wrong-survey-484.pdf': await sign(rtcFixture(now, { survey: '484', hissa: null })),
  'x-reject-old-rtc-2024-25.pdf': await sign(rtcFixture(now, { year: '2024-25' })),
  'x-reject-ec-only-9yr.pdf': await sign(ecFixture(now, { years: 9 })),
};
for (const [name, data] of Object.entries(files)) await writeFile(path.join(out, name), data);
await writeFile(
  path.join(out, 'README.txt'),
  [
    'DEV TEST FIXTURES for Sy. 483/2, Kollegal (seeded test parcel). NOT government documents.',
    'Signed by "DEV Tahsildar Kollegal - TEST SIGNER - NOT GOVT" under the local dev CA in ' + config.devKeyDir,
    '',
    'Upload 1 + 2 + 3 to a 483/2 plot: all ACCEPTED, 30-year EC badge, records re-checked from the PDFs.',
    'Upload 5 as the RTC: the PTCL engine flags HIGH_RISK_GRANT.',
    'Files starting with x- must be REJECTED with the code in their name.',
  ].join('\n'),
);
console.log(`Wrote ${Object.keys(files).length} PDFs to ${out}`);
