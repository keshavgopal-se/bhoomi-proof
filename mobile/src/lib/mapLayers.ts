import { useEffect, useState } from 'react';
import { openVault } from '../storage/vault';
import { useApp } from './app';
import { useNet } from './network';

/** An online imagery layer the server allows (see GET /api/v1/app/config map_layers). */
export interface MapLayer {
  id: string;
  name: string;
  tiles: string[];
  max_zoom: number;
  attribution: string;
}

const MAP = 'map';
let choice: string | null = null;
const listeners = new Set<(c: string | null) => void>();
let loaded = false;

async function load() {
  if (loaded) return;
  loaded = true;
  choice = (await (await openVault()).kvGet<string>('map_layer')) ?? null;
  listeners.forEach((l) => l(choice));
}

/**
 * Satellite streaming while online; the plain map (or the field pack's own imagery) otherwise.
 * The first allowed layer is the default; the choice is kept on the device.
 */
export function useMapLayer() {
  const { config } = useApp();
  const net = useNet();
  const layers: MapLayer[] = (config as any)?.map_layers ?? [];
  const [c, setC] = useState<string | null>(choice);
  useEffect(() => {
    listeners.add(setC);
    void load();
    return () => {
      listeners.delete(setC);
    };
  }, []);
  const selected = c ?? layers[0]?.id ?? MAP;
  const active = net.online ? (layers.find((l) => l.id === selected) ?? null) : null;
  const cycle = async () => {
    const ids = [...layers.map((l) => l.id), MAP];
    const next = ids[(ids.indexOf(selected) + 1) % ids.length] ?? MAP;
    choice = next;
    listeners.forEach((l) => l(next));
    await (await openVault()).kvSet('map_layer', next);
  };
  return { layers, active, online: net.online, selected, cycle };
}
