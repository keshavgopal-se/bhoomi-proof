export interface PackManifest {
  format: string;
  kind: 'PLOT' | 'DISTRICT';
  plot_id: string | null;
  district: string | null;
  created_at: string;
  bounds: [number, number, number, number];
  center: [number, number];
  vector_zooms: [number, number];
  imagery_zooms: [number, number];
  imagery_source: string;
  imagery_attribution?: string;
  parcel_count: number;
}
export interface PackMeta {
  id: string;
  sha256: string;
  byte_size: number;
  downloaded_at: number;
  manifest: PackManifest;
}
export type FC = { type: 'FeatureCollection'; features: { type: 'Feature'; geometry: any; properties: Record<string, any> }[] };
export interface Overlay {
  layers: { parcels: FC; parcel_labels?: FC; roads: FC; water: FC; eco_buffers: FC; plot?: FC };
}
export interface PackContents {
  overlay: Overlay;
  keys: { keys: any[] };
  report: any | null;
}
