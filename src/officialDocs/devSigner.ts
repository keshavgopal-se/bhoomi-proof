import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import forge from 'node-forge';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { P12Signer } from '@signpdf/signer-p12';
import signpdfModule from '@signpdf/signpdf';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const signpdf: { sign(pdf: Buffer, signer: unknown, when?: Date): Promise<Buffer> } = (signpdfModule as any).default ?? signpdfModule;

/**
 * DEV / TEST ONLY. A local "document-signing CA" and signer that stand in for the CCA-licensed
 * certificates on real Bhoomi / Kaveri PDFs, so Path A can be tested end to end. The CA is named
 * "NOT GOVT" and is trusted only when OFFICIAL_DOC_TRUST_DEV_CA is on (never in production).
 */
import { DEV_CA_FILE_NAME } from './constants.js';
export const DEV_CA_FILE = DEV_CA_FILE_NAME;
const DEV_SIGNER_FILE = 'official-doc-dev-signer.p12';
const P12_PASS = 'dev-only';

function makeCert(
  subject: string,
  issuer: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } | null,
  keys: forge.pki.rsa.KeyPair,
  isCa: boolean,
): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = forge.util.bytesToHex(forge.random.getBytesSync(8)).replace(/^[89a-f]/, '1');
  cert.validity.notBefore = new Date('2020-01-01T00:00:00Z');
  cert.validity.notAfter = new Date('2040-01-01T00:00:00Z');
  const attrs = [{ name: 'commonName', value: subject }, { name: 'organizationName', value: 'BhoomiProof DEV (NOT GOVT)' }, { name: 'countryName', value: 'IN' }];
  cert.setSubject(attrs);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : attrs);
  cert.setExtensions(
    isCa
      ? [{ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true }]
      : [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true }],
  );
  cert.sign(issuer ? issuer.key : keys.privateKey, forge.md.sha256.create());
  return cert;
}

/** Create (once) and return the dev CA PEM + the signer's PKCS#12, stored under keyDir. */
export function ensureDevDocSigner(keyDir: string): { caPem: string; p12: Buffer } {
  const caPath = path.join(keyDir, DEV_CA_FILE);
  const p12Path = path.join(keyDir, DEV_SIGNER_FILE);
  if (existsSync(caPath) && existsSync(p12Path)) return { caPem: readFileSync(caPath, 'utf8'), p12: readFileSync(p12Path) };
  mkdirSync(keyDir, { recursive: true });
  const caKeys = forge.pki.rsa.generateKeyPair(2048);
  const ca = makeCert('BhoomiProof DEV Document CA - NOT GOVT', null, caKeys, true);
  const signerKeys = forge.pki.rsa.generateKeyPair(2048);
  const signer = makeCert('DEV Tahsildar Kollegal - TEST SIGNER - NOT GOVT', { cert: ca, key: caKeys.privateKey }, signerKeys, false);
  const p12Asn = forge.pkcs12.toPkcs12Asn1(signerKeys.privateKey, [signer, ca], P12_PASS, { algorithm: '3des' });
  const p12 = Buffer.from(forge.asn1.toDer(p12Asn).getBytes(), 'binary');
  const caPem = forge.pki.certificateToPem(ca);
  writeFileSync(caPath, caPem);
  writeFileSync(p12Path, p12);
  return { caPem, p12 };
}

/** A self-signed signer that no trusted CA issued (for the "untrusted signer" test). */
export function rogueSignerP12(): Buffer {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = makeCert('Some Notary - Self Signed', null, keys, false);
  return Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], P12_PASS, { algorithm: '3des' })).getBytes(), 'binary');
}

/** Plain text PDF (one line per entry). Unsigned unless sign() is applied: that is a "Print to PDF" copy. */
export async function textPdf(title: string, lines: string[]): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  page.drawText(title, { x: 40, y: 800, size: 14, font: bold });
  page.drawText('DEV TEST FIXTURE - NOT A GOVERNMENT DOCUMENT', { x: 40, y: 782, size: 9, font, color: rgb(0.7, 0, 0) });
  let y = 756;
  for (const line of lines) {
    page.drawText(line, { x: 40, y, size: 10, font });
    y -= 16;
  }
  return doc;
}

export async function unsignedPdf(title: string, lines: string[]): Promise<Buffer> {
  return Buffer.from(await (await textPdf(title, lines)).save({ useObjectStreams: false }));
}

export async function signedPdf(title: string, lines: string[], p12: Buffer, signingTime = new Date()): Promise<Buffer> {
  const doc = await textPdf(title, lines);
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: 'Digitally signed official record (DEV TEST)',
    contactInfo: 'dev@bhoomiproof.invalid',
    name: 'DEV TEST SIGNER',
    location: 'Kollegal',
    signingTime,
  });
  const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  const signer = new P12Signer(p12, { passphrase: P12_PASS });
  return Buffer.from(await signpdf.sign(bytes, signer, signingTime));
}
