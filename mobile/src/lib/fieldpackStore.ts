import type { Source } from 'pmtiles';
import { idbAll, idbDel, idbGet, idbPut, openIdb } from '../storage/idb';
import type { PackContents, PackMeta } from './fieldpackTypes';

// Field packs are public reference data (cadastral maps + public keys), kept unencrypted.
const db = () => openIdb('bhoomiproof-fieldpacks', ['meta', 'files']);

export async function storePack(meta: PackMeta, files: Record<string, Uint8Array>) {
  const d = await db();
  for (const [name, data] of Object.entries(files)) await idbPut(d, 'files', `${meta.id}/${name}`, data);
  await idbPut(d, 'meta', meta.id, meta);
}
export async function listPacks(): Promise<PackMeta[]> {
  return (await idbAll<PackMeta>(await db(), 'meta')).sort((a, b) => b.downloaded_at - a.downloaded_at);
}
async function file(id: string, name: string): Promise<Uint8Array | undefined> {
  return idbGet<Uint8Array>(await db(), 'files', `${id}/${name}`);
}
export async function readContents(id: string): Promise<PackContents> {
  const dec = (b?: Uint8Array) => (b ? JSON.parse(new TextDecoder().decode(b)) : null);
  return { overlay: dec(await file(id, 'cadastral_overlay.geojson')), keys: dec(await file(id, 'verification_keys.json')), report: dec(await file(id, 'signed_report.json')) };
}
/** pmtiles Source backed by the bytes in IndexedDB (used through the pmtiles:// protocol in maplibre-gl). */
export async function pmtilesSource(id: string, name: 'tiles.pmtiles' | 'imagery.pmtiles'): Promise<Source | string> {
  const bytes = (await file(id, name))!;
  return {
    getKey: () => `${id}-${name}`,
    getBytes: async (offset: number, length: number) => ({ data: bytes.slice(offset, offset + length).buffer }),
  };
}
export async function deletePack(id: string) {
  const d = await db();
  for (const n of ['manifest.json', 'tiles.pmtiles', 'imagery.pmtiles', 'cadastral_overlay.geojson', 'verification_keys.json', 'signed_report.json']) await idbDel(d, 'files', `${id}/${n}`);
  await idbDel(d, 'meta', id);
}
