import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import { signSessionToken } from '../auth.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db.js';
import { ApiError } from '../errors.js';
import { enforceRateLimit } from '../rateLimit.js';
import type { Actor } from './plotService.js';

/** Sends the SMS. 'mock' in dev/test (fixed code 123456), MSG91 in production (see sms/msg91.ts). */
export interface OtpProvider {
  readonly name: string;
  /** Returns the code to store. A gateway that generates its own code would verify remotely instead. */
  send(phoneE164: string, code: string): Promise<void>;
  /** The code to issue: random for a real gateway, the fixed test code for the mock. */
  issueCode(): string;
}

/** Local/dev provider: no SMS is sent and the code is always the configured test code (123456). */
export class MockOtpProvider implements OtpProvider {
  readonly name = 'mock';
  readonly sent: { phone: string; code: string }[] = [];
  constructor(private readonly testCode: string) {}
  issueCode(): string {
    return this.testCode;
  }
  async send(phone: string, code: string): Promise<void> {
    this.sent.push({ phone, code });
  }
}

/** Random 6-digit code, for real gateways. */
export const randomOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export const SELF_SERVICE_ROLES = ['OWNER', 'BROKER', 'BUYER'] as const;
export type SelfServiceRole = (typeof SELF_SERVICE_ROLES)[number];

const MAX_ATTEMPTS = 5;

/** Accepts 98765 43210, 098765-43210, +91 98765 43210, 919876543210. Returns +91XXXXXXXXXX or null. */
export function normaliseIndianMobile(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, '');
  const m = /^(?:\+?91|0)?([6-9][0-9]{9})$/.exec(digits);
  return m ? `+91${m[1]}` : null;
}

export function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)} ••••• ${phone.slice(-5)}`;
}

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly redis: Redis,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    readonly otp: OtpProvider,
  ) {}

  private hmac(phone: string, code: string): string {
    return createHmac('sha256', `bp-otp:${this.config.authJwtSecret}`).update(`${phone}|${code}`).digest('hex');
  }

  /** POST /api/v1/auth/otp/request */
  async requestOtp(rawPhone: string, ip: string) {
    const phone = normaliseIndianMobile(rawPhone);
    if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Enter a 10-digit Indian mobile number');
    const now = this.clock.now();
    // 3 codes per number per 10 minutes, 20 per IP per hour by default (SMS pumping protection).
    await enforceRateLimit(this.redis, `otp-phone:${phone}`, 3, 600, now);
    await enforceRateLimit(this.redis, `otp-ip:${ip}`, this.config.otpIpRateLimitPerHour, 3600, now);
    const code = this.otp.issueCode();
    const expires = new Date(now.getTime() + this.config.otpTtlSeconds * 1000);
    // A new code replaces any earlier one.
    await this.db.query(`UPDATE otp_challenges SET consumed_at = $2 WHERE phone_e164 = $1 AND consumed_at IS NULL`, [phone, now]);
    const { rows } = await this.db.query<{ challenge_id: string }>(
      `INSERT INTO otp_challenges (phone_e164, code_hmac, provider, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING challenge_id`,
      [phone, this.hmac(phone, code), this.otp.name, expires, now],
    );
    try {
      await this.otp.send(phone, code);
    } catch (e) {
      await this.db.query(`UPDATE otp_challenges SET consumed_at = $2 WHERE challenge_id = $1`, [rows[0]!.challenge_id, now]);
      console.warn(`[otp] ${this.otp.name} send failed: ${(e as Error).message}`);
      throw new ApiError(502, 'SMS_SEND_FAILED', 'Could not send the SMS code. Please try again in a minute.');
    }
    return {
      challenge_id: rows[0]!.challenge_id,
      phone_masked: maskPhone(phone),
      expires_in_s: this.config.otpTtlSeconds,
      resend_after_s: 30,
      // Shown only by the mock provider so testers know what to type.
      ...(this.otp.name === 'mock' ? { test_mode: true, test_code_hint: this.config.otpTestCode } : {}),
    };
  }

  /** POST /api/v1/auth/otp/verify - creates the account on first login. */
  async verifyOtp(input: { phone: string; code: string; role?: SelfServiceRole; full_name?: string; preferred_lang?: 'en' | 'kn' }) {
    const phone = normaliseIndianMobile(input.phone);
    if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Enter a 10-digit Indian mobile number');
    const now = this.clock.now();
    const { rows } = await this.db.query<{ challenge_id: string; code_hmac: string; attempts: number; expires_at: Date }>(
      `SELECT challenge_id, code_hmac, attempts, expires_at FROM otp_challenges
        WHERE phone_e164 = $1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [phone],
    );
    const ch = rows[0];
    if (!ch) throw new ApiError(400, 'OTP_NOT_REQUESTED', 'Request a new code first');
    if (ch.expires_at <= now) throw new ApiError(400, 'OTP_EXPIRED', 'This code has expired. Request a new one.');
    if (ch.attempts >= MAX_ATTEMPTS) throw new ApiError(429, 'OTP_LOCKED', 'Too many wrong codes. Request a new one.');
    const expected = Buffer.from(ch.code_hmac, 'hex');
    const got = Buffer.from(this.hmac(phone, String(input.code).trim()), 'hex');
    if (!timingSafeEqual(expected, got)) {
      const upd = await this.db.query<{ attempts: number }>(
        `UPDATE otp_challenges SET attempts = attempts + 1 WHERE challenge_id = $1 RETURNING attempts`,
        [ch.challenge_id],
      );
      const left = MAX_ATTEMPTS - upd.rows[0]!.attempts;
      throw new ApiError(400, 'OTP_INVALID', 'Wrong code', { attempts_left: Math.max(0, left) });
    }
    await this.db.query(`UPDATE otp_challenges SET consumed_at = $2 WHERE challenge_id = $1`, [ch.challenge_id, now]);

    const existing = await this.db.query<{ user_id: string; role: Actor['role']; full_name: string | null; preferred_lang: string }>(
      `SELECT user_id, role, full_name, preferred_lang FROM users WHERE phone_e164 = $1`,
      [phone],
    );
    let user = existing.rows[0];
    const isNew = !user;
    if (!user) {
      if (!input.role) {
        // Valid code, but we need to know who they are: the app shows the role step and verifies again.
        await this.db.query(`UPDATE otp_challenges SET consumed_at = NULL WHERE challenge_id = $1`, [ch.challenge_id]);
        throw new ApiError(409, 'PROFILE_REQUIRED', 'New number: choose seller, broker or buyer', { needs: ['role', 'full_name'] });
      }
      const ins = await this.db.query<{ user_id: string; role: Actor['role']; full_name: string | null; preferred_lang: string }>(
        `INSERT INTO users (phone_e164, full_name, role, preferred_lang, last_login_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (phone_e164) DO UPDATE SET last_login_at = EXCLUDED.last_login_at
         RETURNING user_id, role, full_name, preferred_lang`,
        [phone, input.full_name?.trim() || null, input.role, input.preferred_lang ?? 'en', now],
      );
      user = ins.rows[0]!;
    } else {
      await this.db.query(
        `UPDATE users SET last_login_at = $2, full_name = COALESCE(full_name, $3), preferred_lang = COALESCE($4, preferred_lang)
          WHERE user_id = $1`,
        [user.user_id, now, input.full_name?.trim() || null, input.preferred_lang ?? null],
      );
    }
    const token = await signSessionToken(this.config.authJwtSecret, { userId: user.user_id, role: user.role }, 30 * 24 * 3600);
    return {
      token,
      new_user: isNew,
      user: { user_id: user.user_id, role: user.role, full_name: user.full_name ?? input.full_name ?? null, phone_masked: maskPhone(phone), preferred_lang: user.preferred_lang },
    };
  }

  async me(actor: Actor) {
    const { rows } = await this.db.query(
      `SELECT user_id, role, full_name, phone_e164, preferred_lang FROM users WHERE user_id = $1`,
      [actor.userId],
    );
    const u = rows[0];
    if (!u) throw new ApiError(401, 'UNAUTHENTICATED', 'Account not found');
    return { user_id: u.user_id, role: u.role, full_name: u.full_name, phone_masked: maskPhone(u.phone_e164), preferred_lang: u.preferred_lang };
  }

  async updateProfile(actor: Actor, body: { full_name?: string; preferred_lang?: 'en' | 'kn' }) {
    await this.db.query(
      `UPDATE users SET full_name = COALESCE($2, full_name), preferred_lang = COALESCE($3, preferred_lang) WHERE user_id = $1`,
      [actor.userId, body.full_name?.trim() || null, body.preferred_lang ?? null],
    );
    return this.me(actor);
  }
}
