import { createHash } from 'node:crypto';

/** Deterministic JSON: object keys sorted recursively, so the same snapshot always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function snapshotHash(parts: {
  plotId: string;
  version: number;
  verifiedAt: Date;
  publicSummary: unknown;
  gatedPayload: unknown;
}): string {
  return sha256Hex(
    canonicalJson({
      plot_id: parts.plotId,
      snapshot_version: parts.version,
      verified_at: parts.verifiedAt.toISOString(),
      public_summary: parts.publicSummary,
      gated_payload: parts.gatedPayload,
    }),
  );
}

/** "8f94...c21a" style fingerprint shown publicly (blueprint 9.1). */
export function truncatedFingerprint(hex: string): string {
  return `${hex.slice(0, 4)}...${hex.slice(-4)}`;
}
