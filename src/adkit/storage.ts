import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where rendered ad-kit PNGs go. Local disk in dev/test, served at /cdn/*; production swaps in an
 * S3/CloudFront implementation with the same interface (Milestone 4 infra).
 */
export interface AdKitStorage {
  /** Store bytes under a relative key and return the public URL. */
  put(key: string, body: Buffer, contentType: string): Promise<string>;
  get(key: string): Promise<Buffer | null>;
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

/** Reject anything that is not a plain relative path (no '..', no absolute paths, no backslashes). */
export function safeStorageKey(key: string): string | null {
  if (!KEY_RE.test(key) || key.split('/').some((p) => p === '.' || p === '..' || p.startsWith('..'))) return null;
  return key;
}

export class LocalDiskStorage implements AdKitStorage {
  private readonly root: string;
  constructor(root: string, private readonly baseUrl: string) {
    this.root = path.resolve(root);
  }

  private resolve(key: string): string | null {
    if (!safeStorageKey(key)) return null;
    const full = path.resolve(this.root, key);
    return full.startsWith(this.root + path.sep) ? full : null;
  }

  async put(key: string, body: Buffer): Promise<string> {
    const full = this.resolve(key);
    if (!full) throw new Error(`Invalid storage key: ${key}`);
    await mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    await writeFile(tmp, body);
    await rename(tmp, full); // atomic: a reader never sees a half-written PNG
    return `${this.baseUrl}/${key}`;
  }

  async get(key: string): Promise<Buffer | null> {
    const full = this.resolve(key);
    if (!full) return null;
    try {
      return await readFile(full);
    } catch {
      return null;
    }
  }
}
