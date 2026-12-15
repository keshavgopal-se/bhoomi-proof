import { useRef } from 'react';
import type { PhotoCaptureProps } from './PhotoCapture.types';
import { Btn } from './ui';

/** Mobile browsers open the rear camera for capture="environment". */
export function PhotoCapture({ enabled, label, onPhoto }: PhotoCaptureProps) {
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        data-testid="photo-input"
        disabled={!enabled}
        style={{ display: 'none' }}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) onPhoto(new Uint8Array(await f.arrayBuffer()));
          e.target.value = '';
        }}
      />
      <Btn label={label} disabled={!enabled} onPress={() => input.current?.click()} testID="shutter" />
    </>
  );
}
