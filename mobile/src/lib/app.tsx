import { createContext, useContext } from 'react';

export interface User {
  user_id: string;
  role: 'OWNER' | 'BROKER' | 'BUYER' | 'ADMIN';
  full_name: string | null;
  phone_masked: string;
  preferred_lang: 'en' | 'kn';
}

export type Route =
  | { name: 'home' }
  | { name: 'capture' }
  | { name: 'plot'; id: string }
  | { name: 'photo'; id: string }
  | { name: 'docs'; id: string }
  | { name: 'analytics'; id: string }
  | { name: 'packs' }
  | { name: 'map'; id: string }
  | { name: 'listing'; id: string }
  | { name: 'leads' }
  | { name: 'chat'; id: string }
  | { name: 'settings' };

export interface AppCtx {
  user: User;
  go: (r: Route) => void;
  back: () => void;
  signOut: () => Promise<void>;
  config: { otp_test_mode: boolean; razorpay_mode: string; jwk: any } | null;
}
export const App = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(App);

export function routeToPath(r: Route): string {
  if (r.name === 'listing') return `v/${r.id}`;
  return 'id' in r ? `${r.name}/${r.id}` : r.name === 'home' ? '' : r.name;
}

export function pathToRoute(path: string): Route | null {
  const parts = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  const [a, b] = parts;
  if (!a) return { name: 'home' };
  if (a === 'v' && b) return { name: 'listing', id: b };
  if (['plot', 'photo', 'docs', 'analytics', 'map', 'chat'].includes(a) && b) return { name: a, id: b } as Route;
  if (['capture', 'packs', 'leads', 'settings'].includes(a)) return { name: a } as Route;
  return null;
}

/** bhoomiproof://v/AB12CD34 or https://bhoomiproof.in/open/AB12CD34 or .../v/AB12CD34 */
export function deepLinkRoute(url: string | null): Route | null {
  if (!url) return null;
  const m = url.match(/(?:\/\/v\/|\/v\/|\/open\/)([A-Za-z0-9]{6,16})/);
  return m ? { name: 'listing', id: m[1]! } : null;
}
