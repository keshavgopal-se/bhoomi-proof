export interface PhotoCaptureProps {
  enabled: boolean;
  label: string;
  onPhoto: (bytes: Uint8Array) => void;
}
