import * as Location from 'expo-location';
import { useEffect, useState } from 'react';
import type { Heading } from './headingTypes';

/**
 * Phone compass (Android/iOS) through expo-location: true north when the OS knows the declination,
 * magnetic otherwise. accuracy 0-3 (3 = high); below 2 we ask the user to calibrate.
 */
export function useHeading(active = true): Heading {
  const [h, setH] = useState<Heading>({ deg: null, accuracy: null, available: true, trueNorth: false });
  useEffect(() => {
    if (!active) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (!perm.granted) await Location.requestForegroundPermissionsAsync();
        sub = await Location.watchHeadingAsync((r) => {
          const useTrue = r.trueHeading >= 0;
          setH({ deg: useTrue ? r.trueHeading : r.magHeading, accuracy: r.accuracy, available: true, trueNorth: useTrue });
        });
        if (cancelled) sub.remove();
      } catch {
        setH({ deg: null, accuracy: null, available: false, trueNorth: false });
      }
    })();
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [active]);
  return h;
}

/** Only the web needs a tap to start the compass (iOS Safari). */
export async function requestCompassPermission() {}
