import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BASE62 } from '../domain/shortCode.js';

export interface RazorpayOrderRequest {
  amount: number; // paise
  currency: 'INR';
  receipt: string; // our pass_id
  notes: Record<string, string>;
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export interface RazorpayClient {
  readonly mode: 'mock' | 'live';
  createOrder(req: RazorpayOrderRequest): Promise<RazorpayOrder>;
}

export class RazorpayApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

/** Razorpay Orders API (https://razorpay.com/docs/api/orders/create/). Works with rzp_test_ and rzp_live_ keys. */
export class LiveRazorpayClient implements RazorpayClient {
  readonly mode = 'live' as const;
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly baseUrl = 'https://api.razorpay.com/v1',
    private readonly timeoutMs = 10000,
  ) {}

  async createOrder(req: RazorpayOrderRequest): Promise<RazorpayOrder> {
    const res = await fetch(`${this.baseUrl}/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
      },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) throw new RazorpayApiError(res.status, body?.error?.description ?? `Razorpay HTTP ${res.status}`);
    return body as RazorpayOrder;
  }
}

/** Offline stand-in for dev and tests: same shapes, no network. */
export class MockRazorpayClient implements RazorpayClient {
  readonly mode = 'mock' as const;
  readonly created: RazorpayOrderRequest[] = [];
  failNext: RazorpayApiError | null = null;

  async createOrder(req: RazorpayOrderRequest): Promise<RazorpayOrder> {
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    this.created.push(req);
    let id = 'order_';
    for (const b of randomBytes(14)) id += BASE62[b % 62];
    return { id, amount: req.amount, currency: req.currency, receipt: req.receipt, status: 'created' };
  }
}

/** X-Razorpay-Signature = hex(HMAC-SHA256(raw_body, webhook_secret)). */
export function razorpaySignature(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyRazorpaySignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(razorpaySignature(rawBody, secret), 'hex');
  const given = Buffer.from(signature, 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
