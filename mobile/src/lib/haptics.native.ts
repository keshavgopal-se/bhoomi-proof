import * as Haptics from 'expo-haptics';
import { Vibration } from 'react-native';

/** Strong buzz when the walker drifts past the 5 m tolerance. */
export function driftBuzz() {
  Vibration.vibrate([0, 250, 120, 250]);
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
}
export function tick() {
  Haptics.selectionAsync().catch(() => {});
}
