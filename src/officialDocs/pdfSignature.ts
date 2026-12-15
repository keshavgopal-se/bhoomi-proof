import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { webcrypto } from 'node:crypto';

pkijs.setEngine('node-webcrypto', new pkijs.CryptoEngine({ name: 'node-webcrypto', crypto: webcrypto as unknown as Crypto }));

/**
 * Digital-signature check for official PDFs (Path A). Bhoomi i-RTC, i-MR and Kaveri 2.0 EC PDFs carry
 * an embedded PKCS#7 / CAdES detached signature from a CCA-licensed signing certificate. A scan or a
 * "Print to PDF" copy has no signature; an edited file no longer matches its signature.
 */
export type SignatureFailure =
  | 'NOT_A_PDF'
  | 'NO_SIGNATURE'
  | 'SIGNATURE_MALFORMED'
  | 'SIGNATURE_INVALID'
  | 'MODIFIED_AFTER_SIGNING'
  | 'UNTRUSTED_SIGNER'
  | 'CERT_NOT_VALID_AT_SIGNING';

export interface SignatureCheck {
  ok: boolean;
  failure?: SignatureFailure;
  detail?: string;
  signer_name?: string;
  signer_issuer?: string;
  signed_at?: Date;
}

const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';

function nameOf(rdn: pkijs.RelativeDistinguishedNames): string {
  const pick = (oid: string) => rdn.typesAndValues.find((t) => t.type === oid)?.value.valueBlock.value as string | undefined;
  return pick(OID_CN) ?? pick(OID_O) ?? 'unknown';
}

export function parsePemBundle(pem: string): pkijs.Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((b) => {
    const der = Buffer.from(b.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, ''), 'base64');
    return pkijs.Certificate.fromBER(new Uint8Array(der).buffer);
  });
}

interface SigLocation {
  byteRange: [number, number, number, number];
  contentsHex: string;
}

/** Find the last signature dictionary's /ByteRange and the /Contents hex it brackets. */
export function locateSignature(pdf: Buffer): SigLocation | null {
  const text = pdf.toString('latin1');
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  let m: RegExpExecArray | null;
  let last: SigLocation | null = null;
  while ((m = re.exec(text))) {
    const br = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
    if (br[0] !== 0 || br[1] <= 0 || br[2] <= br[1] || br[2] + br[3] > pdf.length) continue;
    const gap = text.slice(br[1], br[2]).trim();
    if (!gap.startsWith('<') || !gap.endsWith('>')) continue;
    last = { byteRange: br, contentsHex: gap.slice(1, -1).replace(/\s/g, '') };
  }
  return last;
}

export async function verifyPdfSignature(pdf: Buffer, trusted: pkijs.Certificate[]): Promise<SignatureCheck> {
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, failure: 'NOT_A_PDF' };
  const loc = locateSignature(pdf);
  if (!loc) return { ok: false, failure: 'NO_SIGNATURE', detail: 'No digital signature found (scanned or printed copy?)' };
  const [, len1, off2, len2] = loc.byteRange;
  // The signature must cover the whole file: nothing may be appended after signing.
  if (off2 + len2 !== pdf.length) {
    return { ok: false, failure: 'MODIFIED_AFTER_SIGNING', detail: 'The file was changed after it was signed' };
  }
  const signed = Buffer.concat([pdf.subarray(0, len1), pdf.subarray(off2, off2 + len2)]);

  let signedData: pkijs.SignedData;
  try {
    const der = Buffer.from(loc.contentsHex.replace(/(00)+$/, ''), 'hex');
    const asn = asn1js.fromBER(new Uint8Array(der).buffer);
    if (asn.offset === -1) throw new Error('bad BER');
    const ci = new pkijs.ContentInfo({ schema: asn.result });
    signedData = new pkijs.SignedData({ schema: ci.content });
  } catch (e) {
    return { ok: false, failure: 'SIGNATURE_MALFORMED', detail: String(e) };
  }

  let verified: pkijs.SignedDataVerifyResult;
  try {
    verified = await signedData.verify({ signer: 0, data: new Uint8Array(signed).buffer, extendedMode: true, checkChain: false });
  } catch (e) {
    const r = e as pkijs.SignedDataVerifyError;
    return { ok: false, failure: 'SIGNATURE_INVALID', detail: r?.message ?? String(e) };
  }
  if (!verified.signatureVerified || !verified.signerCertificate) {
    return { ok: false, failure: 'SIGNATURE_INVALID', detail: 'The signature does not match the document' };
  }
  const signer = verified.signerCertificate;
  const signerName = nameOf(signer.subject);
  const issuerName = nameOf(signer.issuer);

  const attrs = signedData.signerInfos[0]?.signedAttrs?.attributes ?? [];
  const timeAttr = attrs.find((a) => a.type === OID_SIGNING_TIME)?.values[0] as asn1js.UTCTime | asn1js.GeneralizedTime | undefined;
  const signedAt = timeAttr?.toDate();

  const at = signedAt ?? new Date();
  if (signer.notBefore.value > at || signer.notAfter.value < at) {
    return { ok: false, failure: 'CERT_NOT_VALID_AT_SIGNING', signer_name: signerName, signer_issuer: issuerName, signed_at: signedAt };
  }
  if (trusted.length === 0) {
    return { ok: false, failure: 'UNTRUSTED_SIGNER', detail: 'No trusted signing authorities configured', signer_name: signerName, signer_issuer: issuerName };
  }
  try {
    const chain = new pkijs.CertificateChainValidationEngine({
      trustedCerts: trusted,
      certs: [signer, ...((signedData.certificates ?? []).filter((c) => c instanceof pkijs.Certificate) as pkijs.Certificate[])],
      checkDate: at,
    });
    const r = await chain.verify();
    if (!r.result) {
      return { ok: false, failure: 'UNTRUSTED_SIGNER', detail: r.resultMessage, signer_name: signerName, signer_issuer: issuerName, signed_at: signedAt };
    }
  } catch (e) {
    return { ok: false, failure: 'UNTRUSTED_SIGNER', detail: String((e as { resultMessage?: string }).resultMessage ?? e), signer_name: signerName, signer_issuer: issuerName };
  }
  return { ok: true, signer_name: signerName, signer_issuer: issuerName, signed_at: signedAt };
}
