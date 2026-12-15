import { Platform } from 'react-native';

/**
 * Where the BhoomiProof API lives.
 * - Web build served by the API at /app: same origin.
 * - Expo dev server / phone: EXPO_PUBLIC_API_URL (e.g. http://192.168.1.20:8080 on the same Wi-Fi).
 */
export function apiBase(): string {
  const env = process.env.EXPO_PUBLIC_API_URL;
  if (env) return env.replace(/\/$/, '');
  if (Platform.OS === 'web' && typeof window !== 'undefined') return window.location.origin;
  return 'http://10.0.2.2:8080'; // Android emulator -> host machine
}

export const NON_GOVT_NOTICE = {
  en: 'BhoomiProof is an independent private platform, not affiliated with the Government of Karnataka.',
  kn: 'ಭೂಮಿಪ್ರೂಫ್ ಸ್ವತಂತ್ರ ಖಾಸಗಿ ವೇದಿಕೆ; ಕರ್ನಾಟಕ ಸರ್ಕಾರದೊಂದಿಗೆ ಸಂಬಂಧ ಹೊಂದಿಲ್ಲ.',
};

/** Walk drift beyond the official parcel edge that triggers a vibration (blueprint 4.2). */
export const DRIFT_ALERT_M = 5;
