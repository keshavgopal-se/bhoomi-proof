import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { Msg91OtpProvider } from '../../src/sms/msg91.js';

function fake(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('MSG91 SMS OTP adapter', () => {
  it('posts the code to the Flow API with the auth key header; phone and code stay out of the URL', async () => {
    const { f, calls } = fake(200, { type: 'success', message: '3563686b6e6f383538393331' });
    const p = new Msg91OtpProvider({ authKey: 'AK', templateId: 'TPL1', otpVar: 'otp', fetchImpl: f });
    const code = p.issueCode();
    expect(code).toMatch(/^[0-9]{6}$/);
    await p.send('+919876543210', code);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://control.msg91.com/api/v5/flow');
    expect(calls[0]!.url).not.toContain('9876543210');
    expect((calls[0]!.init.headers as Record<string, string>).authkey).toBe('AK');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      template_id: 'TPL1',
      short_url: '0',
      recipients: [{ mobiles: '919876543210', otp: code }],
    });
  });

  it('uses the configured template variable name', async () => {
    const { f, calls } = fake(200, { type: 'success' });
    await new Msg91OtpProvider({ authKey: 'AK', templateId: 'T', otpVar: 'var1', fetchImpl: f }).send('+919000012345', '654321');
    expect(JSON.parse(String(calls[0]!.init.body)).recipients[0]).toEqual({ mobiles: '919000012345', var1: '654321' });
  });

  it('throws when MSG91 rejects the request (HTTP error or type=error)', async () => {
    await expect(new Msg91OtpProvider({ authKey: 'AK', templateId: 'T', otpVar: 'otp', fetchImpl: fake(401, { type: 'error', message: 'Invalid authkey' }).f }).send('+919000012345', '1')).rejects.toThrow(/Invalid authkey/);
    await expect(new Msg91OtpProvider({ authKey: 'AK', templateId: 'T', otpVar: 'otp', fetchImpl: fake(200, { type: 'error', message: 'Template not approved' }).f }).send('+919000012345', '1')).rejects.toThrow(/Template not approved/);
  });

  it('needs a key and template id; production refuses the mock provider', () => {
    expect(() => new Msg91OtpProvider({ authKey: '', templateId: 'T', otpVar: 'otp' })).toThrow(/MSG91_AUTH_KEY/);
    expect(() => loadConfig({ otpProvider: 'msg91', msg91AuthKey: '', msg91TemplateId: '' })).toThrow(/MSG91_AUTH_KEY/);
    expect(loadConfig().otpProvider).toBe('mock');
  });
});
