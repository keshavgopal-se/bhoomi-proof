export interface PhotoCaptureProps {
  enabled: boolean;
  label: string;
  onPhoto: (bytes: Uint8Array) => void;
  /** GPS and direction tags the camera writes into the file (Android/iOS). */
  exif?: () => Record<string, unknown>;
}
