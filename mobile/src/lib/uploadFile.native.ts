import { File, Paths } from 'expo-file-system';

/** React Native FormData needs a file URI; write the bytes to a temp cache file. */
export function formFile(bytes: Uint8Array, name: string, type: string): any {
  const f = new File(Paths.cache, `upload-${Date.now()}-${name}`);
  f.write(bytes);
  return { uri: f.uri, name, type };
}
export async function readUri(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
