import { runSync } from './sync';

/** Browsers have no background task: sync whenever the connection comes back, and every minute. */
export async function registerBackgroundSync() {
  window.addEventListener('online', () => void runSync({ reason: 'online' }));
  setInterval(() => void runSync({ reason: 'interval' }), 60000);
  return true;
}
