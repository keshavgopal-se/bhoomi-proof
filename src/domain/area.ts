/** Karnataka revenue units: 1 acre = 40 guntas; 1 acre = 4046.8564224 m². */
export const SQM_PER_ACRE = 4046.8564224;
export const SQM_PER_GUNTA = SQM_PER_ACRE / 40;

/** Parse an RTC extent such as "1-39", "1-39-08" (acre-gunta-anna) or "0-20". Returns guntas. */
export function parseAcreGuntas(extent: string): number {
  const m = /^\s*(\d+)\s*[-.]\s*(\d{1,2})(?:\s*[-.]\s*(\d{1,2}))?\s*$/.exec(extent);
  if (!m) throw new Error(`Unparseable RTC extent: ${extent}`);
  const acres = Number(m[1]);
  const guntas = Number(m[2]);
  const annas = m[3] ? Number(m[3]) : 0; // 1 gunta = 16 annas
  if (guntas >= 40) throw new Error(`Guntas must be < 40 in extent: ${extent}`);
  if (annas >= 16) throw new Error(`Annas must be < 16 in extent: ${extent}`);
  return acres * 40 + guntas + annas / 16;
}

export function guntasToSqm(guntas: number): number {
  return guntas * SQM_PER_GUNTA;
}

export function sqmToGuntas(sqm: number): number {
  return sqm / SQM_PER_GUNTA;
}

export function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}
