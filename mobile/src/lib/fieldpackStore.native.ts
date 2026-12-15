import { Directory, File, Paths } from 'expo-file-system';
import type { PackContents, PackMeta } from './fieldpackTypes';

const root = () => {
  const d = new Directory(Paths.document, 'fieldpacks');
  if (!d.exists) d.create({ intermediates: true });
  return d;
};

export async function storePack(meta: PackMeta, files: Record<string, Uint8Array>) {
  const dir = new Directory(root(), meta.id);
  if (!dir.exists) dir.create();
  for (const [name, data] of Object.entries(files)) {
    const f = new File(dir, name);
    if (f.exists) f.delete();
    f.write(data);
  }
  new File(dir, 'meta.json').write(JSON.stringify(meta));
}
export async function listPacks(): Promise<PackMeta[]> {
  const out: PackMeta[] = [];
  for (const entry of root().list()) {
    if (!(entry instanceof Directory)) continue;
    const m = new File(entry, 'meta.json');
    if (m.exists) out.push(JSON.parse(await m.text()));
  }
  return out.sort((a, b) => b.downloaded_at - a.downloaded_at);
}
export async function readContents(id: string): Promise<PackContents> {
  const read = async (n: string) => {
    const f = new File(root(), id, n);
    return f.exists ? JSON.parse(await f.text()) : null;
  };
  return { overlay: await read('cadastral_overlay.geojson'), keys: await read('verification_keys.json'), report: await read('signed_report.json') };
}
/** MapLibre Native reads PMTiles straight from disk: pmtiles://file:///... */
export async function pmtilesSource(id: string, name: 'tiles.pmtiles' | 'imagery.pmtiles'): Promise<string> {
  return `pmtiles://${new File(root(), id, name).uri}`;
}
export async function deletePack(id: string) {
  const d = new Directory(root(), id);
  if (d.exists) d.delete();
}
