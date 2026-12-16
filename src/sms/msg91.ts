import { randomOtp, type OtpProvider } from '../services/authService.js';

export interface Msg91Options {
  authKey: string;
  /** MSG91 Flow template id, linked to the DLT-approved OTP template. */
  templateId: string;
  /** Name of the template variable that carries the code (##otp## by default). */
  otpVar: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Production SMS OTP through MSG91 (Flow API, POST /api/v5/flow).
 * We generate and verify the code ourselves (HMAC in otp_challenges), so MSG91 only delivers the SMS.
 * The phone number and code go in the JSON body, never in the URL, so they stay out of access logs.
 * India needs DLT: the template must be DLT-approved and linked in MSG91 before this goes live.
 */
export class Msg91OtpProvider implements OtpProvider {
  readonly name = 'msg91';
  constructor(private readonly o: Msg91Options) {
    if (!o.authKey || !o.templateId) throw new Error('OTP_PROVIDER=msg91 needs MSG91_AUTH_KEY and MSG91_TEMPLATE_ID');
  }

  issueCode(): string {
    return randomOtp();
  }

  async send(phoneE164: string, code: string): Promise<void> {
    const f = this.o.fetchImpl ?? fetch;
    const res = await f(`${this.o.baseUrl ?? 'https://control.msg91.com'}/api/v5/flow`, {
      method: 'POST',
      headers: { authkey: this.o.authKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        template_id: this.o.templateId,
        short_url: '0',
        recipients: [{ mobiles: phoneE164.replace(/^\+/, ''), [this.o.otpVar]: code }],
      }),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 8000),
    });
    const body = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
    if (!res.ok || body.type !== 'success') {
      throw new Error(`MSG91 ${res.status}: ${body.message ?? 'send failed'}`);
    }
  }
}
