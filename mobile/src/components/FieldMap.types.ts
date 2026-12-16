import type { Overlay } from '../lib/fieldpackTypes';
export interface FieldMapProps {
  /** Downloaded field pack to draw from (offline PMTiles). */
  packId?: string | null;
  /** GeoJSON overlay to draw when there is no pack (or as a fallback). */
  overlay?: Overlay | null;
  center: [number, number];
  zoom?: number;
  live?: any;
  height?: number;
  testID?: string;
  /** Credit line for the pack's own imagery (manifest imagery_attribution). */
  imageryAttribution?: string;
}
