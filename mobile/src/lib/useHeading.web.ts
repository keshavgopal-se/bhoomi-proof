import { useEffect, useState } from 'react';
import type { Heading } from './headingTypes';

declare global {
  interface Window {
    __bpHeading?: number;
  }
}

/**
 * Browser compass: iOS Safari gives webkitCompassHeading (after a permission prompt); Android Chrome
 * gives deviceorientationabsolute, where heading = 360 - alpha. Desktop browsers have no compass.
 */
export function useHeading(active = true): Heading {
  const [h, setH] = useState<Heading>({ deg: null, accuracy: null, available: true, trueNorth: false });
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    let got = false;
    const onAbs = (e: DeviceOrientationEvent) => {
      const ios = (e as unknown as { webkitCompassHeading?: number; webkitCompassAccuracy?: number }).webkitCompassHeading;
      let deg: number | null = null;
      let accuracy: number | null = null;
      if (typeof ios === 'number') {
        deg = ios;
        const acc = (e as unknown as { webkitCompassAccuracy?: number }).webkitCompassAccuracy ?? -1;
        accuracy = acc < 0 ? 0 : acc <= 15 ? 3 : acc <= 30 ? 2 : 1;
      } else if (e.alpha !== null && (e.absolute || e.type === 'deviceorientationabsolute')) {
        deg = (360 - e.alpha) % 360;
      }
      if (deg === null) return;
      got = true;
      window.__bpHeading = deg;
      setH({ deg, accuracy, available: true, trueNorth: false });
    };
    window.addEventListener('deviceorientationabsolute', onAbs as EventListener);
    window.addEventListener('deviceorientation', onAbs as EventListener);
    // No reading within 3 s: treat as no compass (desktop).
    const t = setTimeout(() => !got && setH((s) => ({ ...s, available: false })), 3000);
    return () => {
      clearTimeout(t);
      window.removeEventListener('deviceorientationabsolute', onAbs as EventListener);
      window.removeEventListener('deviceorientation', onAbs as EventListener);
    };
  }, [active]);
  return h;
}

/** iOS 13+ needs a user tap before orientation events flow. */
export async function requestCompassPermission() {
  const D = (globalThis as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (D?.requestPermission) await D.requestPermission().catch(() => 'denied');
}
