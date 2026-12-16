import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { Fix } from './geo';

/** Live high-accuracy GPS. Works on Android/iOS and on web (navigator.geolocation). */
export function useGps(active = true) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listeners = useRef(new Set<(f: Fix) => void>());

  useEffect(() => {
    if (!active) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    let lastAt = 0;
    let poll: ReturnType<typeof setInterval> | null = null;
    const emit = (loc: Location.LocationObject) => {
      lastAt = Date.now();
      const f: Fix = { lat: loc.coords.latitude, lng: loc.coords.longitude, accuracy: loc.coords.accuracy ?? null, at: loc.timestamp, altitude: loc.coords.altitude ?? null };
      setFix(f);
      for (const l of listeners.current) l(f);
    };
    (async () => {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        setError('Location permission is needed to capture a plot.');
        return;
      }
      sub = await Location.watchPositionAsync(
        { accuracy: Location.LocationAccuracy.BestForNavigation, distanceInterval: 0, timeInterval: 1000 },
        emit,
        (reason) => setError(String(reason)),
      );
      if (cancelled) sub.remove();
      // Some browsers (Safari) deliver watchPosition updates only on movement: poll when it goes quiet.
      if (Platform.OS === 'web' && !cancelled) {
        // (expo-location's web getCurrentPosition allows cached fixes, so call the browser API with maximumAge 0.)
        poll = setInterval(() => {
          if (Date.now() - lastAt < 900) return;
          navigator.geolocation.getCurrentPosition(
            (p) => emit({ coords: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, altitude: p.coords.altitude, altitudeAccuracy: null, heading: null, speed: null }, timestamp: p.timestamp }),
            () => {},
            { enableHighAccuracy: true, maximumAge: 0, timeout: 5000 },
          );
        }, 1000);
      }
    })();
    return () => {
      cancelled = true;
      sub?.remove();
      if (poll) clearInterval(poll);
    };
  }, [active]);

  return { fix, error, onFix: (l: (f: Fix) => void) => {
      listeners.current.add(l);
      return () => {
        listeners.current.delete(l);
      };
    }, };
}
