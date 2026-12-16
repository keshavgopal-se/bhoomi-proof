import { apiBase } from './config';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body: any) {
    super(message);
  }
  /** Server answered: retrying the same request will not help. */
  get permanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

let token: string | null = null;
let lang = 'en';
export const setToken = (t: string | null) => {
  token = t;
};
export const setApiLang = (l: string) => {
  lang = l;
};

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; form?: FormData; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Accept-Language': lang };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), init.timeoutMs ?? 20000);
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body, signal: ctl.signal });
  } catch (e) {
    throw new ApiError(0, 'NETWORK', `No connection (${e instanceof Error ? e.message : String(e)})`, null);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  const json = text ? safeJson(text) : null;
  if (!res.ok) throw new ApiError(res.status, json?.error ?? 'HTTP_' + res.status, json?.message ?? res.statusText, json);
  return json as T;
}

export async function apiBytes(path: string): Promise<{ bytes: Uint8Array; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, { headers });
  } catch {
    throw new ApiError(0, 'NETWORK', 'No connection', null);
  }
  if (!res.ok) throw new ApiError(res.status, 'HTTP_' + res.status, res.statusText, null);
  return { bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
