import { useEffect, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';

/**
 * Browsers cannot block screenshots. The web build instead: blurs the report whenever the tab is
 * hidden or loses focus (screen-share pickers, app switchers), disables copy / right-click / print,
 * and relies on the per-viewer watermark.
 */
export function Secure({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const hide = () => setHidden(true);
    const show = () => setHidden(document.hidden);
    const block = (e: Event) => e.preventDefault();
    document.addEventListener('visibilitychange', show);
    window.addEventListener('blur', hide);
    window.addEventListener('focus', show);
    document.addEventListener('copy', block);
    document.addEventListener('contextmenu', block);
    const style = document.createElement('style');
    style.textContent = '@media print { body { display: none !important; } } [data-secure="on"] { user-select: none; -webkit-user-select: none; }';
    document.head.appendChild(style);
    return () => {
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('blur', hide);
      window.removeEventListener('focus', show);
      document.removeEventListener('copy', block);
      document.removeEventListener('contextmenu', block);
      style.remove();
    };
  }, []);
  return (
    <View style={{ flex: 1 }} testID="secure-root" {...({ dataSet: { secure: 'on' } } as any)}>
      <View style={{ flex: 1, ...({ filter: hidden ? 'blur(18px)' : 'none' } as any) }} testID={hidden ? 'secure-blurred' : 'secure-clear'}>
        {children}
      </View>
      {hidden ? (
        <Text style={{ position: 'absolute', top: '40%', left: 0, right: 0, textAlign: 'center', fontWeight: '700', fontSize: 16 }}>Report hidden while this tab is not in focus</Text>
      ) : null}
    </View>
  );
}
