export function formFile(bytes: Uint8Array, name: string, type: string): any {
  return new File([bytes as BlobPart], name, { type });
}
export async function readUri(uri: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(uri)).arrayBuffer());
}
/** On web the picker already gives a File; nothing to convert. */
export function formFileFromUri(_uri: string, _name: string, _type: string, file?: File): any {
  return file;
}
