import * as Network from 'expo-network';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

export interface Net {
  online: boolean;
  /** Wi-Fi or Ethernet. Web cannot tell, so any connection counts. */
  unmetered: boolean;
}

export async function currentNet(): Promise<Net> {
  if (Platform.OS === 'web') return { online: navigator.onLine, unmetered: navigator.onLine };
  const s = await Network.getNetworkStateAsync();
  const online = !!s.isConnected && s.isInternetReachable !== false;
  return { online, unmetered: online && (s.type === Network.NetworkStateType.WIFI || s.type === Network.NetworkStateType.ETHERNET) };
}

export function useNet(): Net {
  const [net, setNet] = useState<Net>({ online: true, unmetered: true });
  useEffect(() => {
    let alive = true;
    const refresh = () => currentNet().then((n) => alive && setNet(n));
    refresh();
    if (Platform.OS === 'web') {
      window.addEventListener('online', refresh);
      window.addEventListener('offline', refresh);
      return () => {
        alive = false;
        window.removeEventListener('online', refresh);
        window.removeEventListener('offline', refresh);
      };
    }
    const sub = Network.addNetworkStateListener(() => refresh());
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return net;
}
