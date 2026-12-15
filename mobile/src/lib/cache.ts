import { useCallback, useEffect, useState } from 'react';
import { openVault } from '../storage/vault';
import { ApiError, api } from './api';

/**
 * Network-first GET with an encrypted on-device copy: when offline the last good answer is shown,
 * marked stale. Used for plots, reports, listings and leads.
 */
export function useCachedGet<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    const v = await openVault();
    const key = `get:${path}`;
    const cached = await v.kvGet<T>(key);
    if (cached) setData(cached);
    try {
      const fresh = await api<T>(path);
      await v.kvSet(key, fresh);
      setData(fresh);
      setStale(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') setStale(true);
      else setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);

  useEffect(() => {
    void load();
  }, [load]);
  return { data, stale, error, loading, reload: load };
}
