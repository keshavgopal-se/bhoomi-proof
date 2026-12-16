import { File, Paths } from 'expo-file-system';

/**
 * Expo's fetch only accepts strings, Blobs and expo-file-system Files as FormData parts
 * (the old React Native `{ uri, name, type }` object is rejected), so write the bytes to a
 * cache file and append the File itself. The .jpg name gives it the image/jpeg type.
 */
export function formFile(bytes: Uint8Array, name: string, _type: string): any {
  const f = new File(Paths.cache, `upload-${Date.now()}-${name}`);
  f.write(bytes);
  return f;
}
export async function readUri(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
/** A picked document (file:// in the app cache) as a FormData part. */
export function formFileFromUri(uri: string, _name: string, _type: string, _file?: unknown): any {
  return new File(uri);
}
