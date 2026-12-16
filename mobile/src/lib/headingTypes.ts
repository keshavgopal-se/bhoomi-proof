export interface Heading {
  /** Degrees clockwise from north, or null before the first reading. */
  deg: number | null;
  /** 0 (unreliable) .. 3 (high); null when the platform does not say. */
  accuracy: number | null;
  /** false when the device has no compass (most laptops). */
  available: boolean;
  trueNorth: boolean;
}
export const needsCalibration = (h: Heading) => h.accuracy !== null && h.accuracy < 2;
