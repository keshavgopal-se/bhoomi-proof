/**
 * DigiLocker / MeriPehchaan e-KYC adapter. The live adapter (OAuth2 code exchange + e-Aadhaar
 * XML) needs partner credentials from the DigiLocker developer programme; Milestone 2 ships the
 * mock used for dev and tests. Both return only what the matcher needs; the raw XML is handed
 * back separately so the caller can prove it discards it.
 */
export interface EkycIdentity {
  full_name: string;
  care_of: string | null;
}

export interface EkycExchangeResult {
  identity: EkycIdentity;
  /** Raw e-Aadhaar XML. Callers must drop it immediately (DPDP data minimisation). */
  rawXml: string;
}

export class DigiLockerError extends Error {
  constructor(
    public readonly code: 'INVALID_GRANT' | 'PROVIDER_UNAVAILABLE',
    message: string,
  ) {
    super(message);
  }
}

export interface DigiLockerAdapter {
  readonly mode: 'mock' | 'live';
  exchangeCode(code: string): Promise<EkycExchangeResult>;
}

const xmlEscape = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Mock codes:
 *   mock:<Full Name>|<care_of>   e.g. "mock:Manjunath S|S/O: Siddappa"
 *   mock-invalid                 -> INVALID_GRANT (expired / reused code)
 *   mock-down                    -> PROVIDER_UNAVAILABLE
 */
export class MockDigiLockerAdapter implements DigiLockerAdapter {
  readonly mode = 'mock' as const;
  async exchangeCode(code: string): Promise<EkycExchangeResult> {
    if (code === 'mock-down') throw new DigiLockerError('PROVIDER_UNAVAILABLE', 'DigiLocker is unavailable');
    const m = /^mock:([^|]{2,120})(?:\|(.{0,120}))?$/u.exec(code);
    if (!m) throw new DigiLockerError('INVALID_GRANT', 'Authorization code is invalid or expired');
    const identity = { full_name: m[1]!.trim(), care_of: m[2]?.trim() || null };
    const rawXml =
      `<?xml version="1.0"?><Certificate><CertificateData><KycRes><UidData>` +
      `<Poi name="${xmlEscape(identity.full_name)}" dob="01-01-1980" gender="M"/>` +
      `<Poa co="${xmlEscape(identity.care_of ?? '')}" dist="Chamarajanagar" state="Karnataka"/>` +
      `</UidData></KycRes></CertificateData></Certificate>`;
    return { identity, rawXml };
  }
}
