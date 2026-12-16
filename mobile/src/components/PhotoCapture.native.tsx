import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { readUri } from '../lib/uploadFile';
import type { PhotoCaptureProps } from './PhotoCapture.types';
import { Btn } from './ui';

/** In-app camera only (no gallery picks), so every photo carries a live GPS fix. */
export function PhotoCapture({ enabled, label, onPhoto, exif }: PhotoCaptureProps) {
  const [perm, requestPerm] = useCameraPermissions();
  const cam = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!perm?.granted) return <Btn label="Allow camera" onPress={requestPerm} testID="camera-permission" />;
  return (
    <View style={{ gap: 10 }}>
      <View style={{ height: 320, borderRadius: 12, overflow: 'hidden' }}>
        <CameraView ref={cam} style={{ flex: 1 }} facing="back" onCameraReady={() => setReady(true)} />
      </View>
      <Btn
        label={label}
        disabled={!enabled || !ready}
        busy={busy}
        testID="shutter"
        onPress={async () => {
          setBusy(true);
          try {
            const pic = await cam.current?.takePictureAsync({ quality: 0.55, exif: false, shutterSound: true, additionalExif: exif?.() });
            if (pic) onPhoto(await readUri(pic.uri));
          } finally {
            setBusy(false);
          }
        }}
      />
    </View>
  );
}
