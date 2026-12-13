import { ApiError } from '../errors.js';
import { capabilitiesFor, type StateCapabilities } from './stateRegistry.js';

/**
 * Backend adapter pattern (blueprint 2.1): one provider per state. Only Karnataka has revenue
 * records, the cadastral lock and paid passes; every other location gets UnsupportedStateProvider,
 * which answers 422 STATE_NOT_SUPPORTED for anything that needs official land records.
 */
export interface LandRecordProvider {
  readonly stateCode: string;
  readonly capabilities: StateCapabilities;
  /** Throws unless Bhoomi/Dishaank verification can run for this state. */
  assertRevenueRecordsAvailable(extra?: Record<string, unknown>): void;
  /** Throws unless a Verified Listing Pass may be sold for this state (used by POST /passes/order). */
  assertPassPurchasable(): void;
}

export class KarnatakaBhoomiProvider implements LandRecordProvider {
  readonly stateCode = 'KA';
  readonly capabilities = capabilitiesFor('KA');
  assertRevenueRecordsAvailable(): void {}
  assertPassPurchasable(): void {}
}

export class UnsupportedStateProvider implements LandRecordProvider {
  readonly capabilities = capabilitiesFor(null);
  constructor(readonly stateCode: string = 'OUTSIDE_KA') {}

  private reject(extra: Record<string, unknown> = {}): never {
    throw new ApiError(422, 'STATE_NOT_SUPPORTED', this.capabilities.banner_en!, {
      state_code: this.stateCode,
      capabilities: this.capabilities,
      banner_en: this.capabilities.banner_en,
      banner_kn: this.capabilities.banner_kn,
      ...extra,
    });
  }
  assertRevenueRecordsAvailable(extra?: Record<string, unknown>): never {
    this.reject(extra);
  }
  assertPassPurchasable(): never {
    this.reject({ paid_listing_pass_enabled: false });
  }
}

export function providerFor(stateCode: string | null): LandRecordProvider {
  return stateCode === 'KA' ? new KarnatakaBhoomiProvider() : new UnsupportedStateProvider(stateCode ?? 'OUTSIDE_KA');
}
