import { Directory, File, Paths } from 'expo-file-system';

/**
 * Expo's fetch only accepts strings, Blobs and expo-file-system Files as FormData parts
 * (the old React Native `{ uri, name, type }` object is rejected), so write the bytes to a
 * cache file and append the File itself. The .jpg name gives it the image/jpeg type.
 */
export function formFile(bytes: Uint8Array | ArrayBuffer | number[], name: string, _type: string): any {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBuffer);
  if (!data.byteLength) throw new Error(`Empty ${name} in the outbox`);
  // App-private document storage: unlike the cache, Android never clears it behind our back.
  const dir = new Directory(Paths.document, 'upload-staging');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  for (const old of dir.list()) {
    // Staged copies older than an hour are leftovers from earlier sends.
    if (old instanceof File && (old.modificationTime ?? 0) < Date.now() - 3600000) old.delete();
  }
  const f = new File(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`);
  f.create({ overwrite: true });
  // A fresh copy: SQLite hands back views whose backing buffer can be larger than the blob.
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  let err = '';
  try {
    f.write(copy);
  } catch (e) {
    err = String(e);
  }
  let staged = new File(f.uri);
  if (!staged.exists || !staged.size) {
    try {
      f.write(toBase64(copy), { encoding: 'base64' });
    } catch (e) {
      err += ` / ${String(e)}`;
    }
    staged = new File(f.uri);
  }
  if (!staged.exists || !staged.size) {
    throw new Error(`Could not stage ${name} (${data.byteLength} bytes; exists=${staged.exists} size=${staged.size} ${err})`);
  }
  return staged;
}
export async function readUri(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
/** A picked document (file:// in the app cache) as a FormData part. */
export function formFileFromUri(uri: string, _name: string, _type: string, _file?: unknown): any {
  return new File(uri);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function toBase64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
  }
  return out;
}
