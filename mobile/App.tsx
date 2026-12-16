import { StatusBar } from 'expo-status-bar';
import * as Linking from 'expo-linking';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { App as AppContext, deepLinkRoute, pathToRoute, routeToPath, type Route, type User } from './src/lib/app';
import { api, setApiLang, setToken } from './src/lib/api';
import { registerBackgroundSync } from './src/lib/backgroundSync';
import { LangContext, type Lang } from './src/lib/i18n';
import { runSync } from './src/lib/sync';
import { openVault } from './src/storage/vault';
import { Analytics } from './src/screens/Analytics';
import { Capture } from './src/screens/Capture';
import { Chat } from './src/screens/Chat';
import { Docs } from './src/screens/Docs';
import { Home } from './src/screens/Home';
import { Leads } from './src/screens/Leads';
import { Listing } from './src/screens/Listing';
import { Login } from './src/screens/Login';
import { MapScreen } from './src/screens/MapScreen';
import { Packs } from './src/screens/Packs';
import { Photo } from './src/screens/Photo';
import { Plot } from './src/screens/Plot';
import { Settings } from './src/screens/Settings';

const WEB_BASE = '/app';

function initialWebRoute(): Route {
  if (Platform.OS !== 'web') return { name: 'home' };
  const p = window.location.pathname.startsWith(WEB_BASE) ? window.location.pathname.slice(WEB_BASE.length) : window.location.pathname;
  return pathToRoute(p) ?? { name: 'home' };
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [lang, setLangState] = useState<Lang>('en');
  const [stack, setStack] = useState<Route[]>([initialWebRoute()]);
  const [config, setConfig] = useState<any>(null);
  const url = Linking.useURL();

  // Restore the session from the encrypted vault (works offline).
  useEffect(() => {
    (async () => {
      const v = await openVault();
      const session = await v.kvGet<{ token: string; user: User }>('session');
      const savedLang = await v.kvGet<Lang>('lang');
      if (savedLang) setLangState(savedLang);
      if (session) {
        setToken(session.token);
        setUser(session.user);
      }
      setReady(true);
      const cfg = await v.kvGet('config');
      if (cfg) setConfig(cfg);
      api('/api/v1/app/config')
        .then(async (c) => {
          setConfig(c);
          await v.kvSet('config', c);
        })
        .catch(() => {});
      await registerBackgroundSync().catch(() => false);
      void runSync({ reason: 'start' });
    })();
  }, []);

  // bhoomiproof://v/{code} deep links from the ad QR / public page.
  useEffect(() => {
    const r = deepLinkRoute(url);
    if (r) setStack((s) => [...s, r]);
  }, [url]);

  const setLang = useCallback(async (l: Lang) => {
    setLangState(l);
    setApiLang(l);
    await (await openVault()).kvSet('lang', l);
  }, []);
  useEffect(() => setApiLang(lang), [lang]);

  const go = useCallback((r: Route) => {
    setStack((s) => [...s, r]);
    if (Platform.OS === 'web') window.history.pushState({}, '', `${WEB_BASE}/${routeToPath(r)}`);
  }, []);
  const back = useCallback(() => {
    if (Platform.OS === 'web' && stack.length > 1) {
      window.history.back();
      return;
    }
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : [{ name: 'home' }]));
  }, [stack.length]);

  // Android hardware/gesture back walks the in-app stack; only the root screen exits the app.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length <= 1) return false;
      back();
      return true;
    });
    return () => sub.remove();
  }, [back, stack.length]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onPop = () => {
      const r = initialWebRoute();
      setStack((s) => {
        const i = s.map((x) => JSON.stringify(x)).lastIndexOf(JSON.stringify(r));
        return i >= 0 ? s.slice(0, i + 1) : [...s, r];
      });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const signIn = async (token: string, u: User) => {
    const v = await openVault();
    await v.kvSet('session', { token, user: u });
    setToken(token);
    setUser(u);
    if (u.preferred_lang) await setLang(u.preferred_lang);
    void runSync({ reason: 'signin' });
  };
  const signOut = async () => {
    await (await openVault()).wipe();
    setToken(null);
    setUser(null);
    setStack([{ name: 'home' }]);
  };

  const route = stack[stack.length - 1]!;
  let screen: React.ReactNode = null;
  if (!ready) screen = <ActivityIndicator style={{ marginTop: 80 }} />;
  else if (!user) screen = <Login onSignedIn={signIn} />;
  else {
    switch (route.name) {
      case 'home': screen = <Home />; break;
      case 'capture': screen = <Capture />; break;
      case 'plot': screen = <Plot key={route.id} id={route.id} />; break;
      case 'photo': screen = <Photo id={route.id} />; break;
      case 'docs': screen = <Docs id={route.id} />; break;
      case 'analytics': screen = <Analytics id={route.id} />; break;
      case 'packs': screen = <Packs />; break;
      case 'map': screen = <MapScreen id={route.id} />; break;
      case 'listing': screen = <Listing key={route.id} id={route.id} />; break;
      case 'leads': screen = <Leads />; break;
      case 'chat': screen = <Chat key={route.id} id={route.id} />; break;
      case 'settings': screen = <Settings />; break;
    }
  }

  return (
    <SafeAreaProvider>
      <LangContext.Provider value={{ lang, setLang }}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#1f6b3a' }} edges={['top']}>
          <View style={{ flex: 1, backgroundColor: '#f4efe4' }}>
            {user ? <AppContext.Provider value={{ user, go, back, signOut, config }}>{screen}</AppContext.Provider> : screen}
          </View>
        </SafeAreaView>
        <StatusBar style="light" />
      </LangContext.Provider>
    </SafeAreaProvider>
  );
}
