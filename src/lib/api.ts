import { GlobalFilters } from '../types/index.ts';

let memoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function buildFilterQuery(filters?: Partial<GlobalFilters>, extra?: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        params.set(k, String(v).trim());
      }
    }
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        params.set(k, String(v).trim());
      }
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function isNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'TypeError' &&
    (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed'))
  );
}

export async function apiFetch<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (memoryAuthToken) {
    headers.set('Authorization', `Bearer ${memoryAuthToken}`);
  }
  const isBinaryOrMultipart =
    options.body instanceof FormData ||
    options.body instanceof Blob ||
    options.body instanceof ArrayBuffer ||
    ArrayBuffer.isView(options.body);
  if (!isBinaryOrMultipart && !headers.has('Content-Type') && options.method && options.method !== 'GET') {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers,
    });
  } catch (err: unknown) {
    if (isNetworkFetchError(err)) {
      const networkErr = new TypeError(
        'Failed to fetch: unable to reach the server (network reset, proxy timeout, or file changed on disk).'
      );
      throw networkErr;
    }
    throw err;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  let isJson = false;

  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
      isJson = true;
    } catch {
      parsed = { error: `Request failed (${res.status}): unexpected non-JSON server response.` };
    }
  } else {
    isJson = true;
  }

  if (!res.ok) {
    throw new Error(String(parsed.error || `Request failed with status ${res.status}`));
  }

  if (!isJson) {
    throw new Error('Server returned an unexpected non-JSON response. Please refresh and try again.');
  }

  return parsed as T;
}

export async function downloadAuthenticatedFile(url: string, fallbackFilename: string): Promise<void> {
  const headers = new Headers();
  if (memoryAuthToken) {
    headers.set('Authorization', `Bearer ${memoryAuthToken}`);
  }

  const res = await fetch(url, { headers });
  if (!res.ok) {
    const errText = await res.text();
    let msg = `Download failed (${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : fallbackFilename;

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}
