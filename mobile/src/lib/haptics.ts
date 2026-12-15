declare global {
  interface Window {
    __bpVibrations?: number;
  }
}
/** navigator.vibrate on Android Chrome; counted for the E2E tests. */
export function driftBuzz() {
  window.__bpVibrations = (window.__bpVibrations ?? 0) + 1;
  navigator.vibrate?.([250, 120, 250]);
}
export function tick() {}
