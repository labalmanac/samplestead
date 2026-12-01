export class ApiError extends Error {
  constructor(message: string, public status: number, public details?: unknown) { super(message); }
}

async function parse(res: Response): Promise<any> {
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401 && !res.url.endsWith('/api/login')) window.dispatchEvent(new Event('samplestead:signed-out'));
    throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status, data?.details);
  }
  return data;
}

const HEAD = { 'x-samplestead': '1' };

export const api = {
  get: <T = any>(url: string): Promise<T> => fetch(`/api${url}`, { credentials: 'same-origin' }).then(parse),
  send: <T = any>(method: string, url: string, body?: unknown): Promise<T> =>
    fetch(`/api${url}`, { method, credentials: 'same-origin', headers: { ...HEAD, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then(parse),
  /** A change that carries the reason for it. The reason is stored with the entry in the history. */
  sendWithReason: <T = any>(method: string, url: string, body: unknown, reason: string): Promise<T> =>
    fetch(`/api${url}`, { method, credentials: 'same-origin', headers: { ...HEAD, 'content-type': 'application/json', 'x-change-reason': encodeURIComponent(reason) }, body: JSON.stringify(body ?? {}) }).then(parse),
  /** Send a form with files and plain fields. */
  form: <T = any>(url: string, fields: Record<string, string | File | null | undefined>): Promise<T> => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') form.append(k, v);
    return fetch(`/api${url}`, { method: 'POST', credentials: 'same-origin', headers: HEAD, body: form }).then(parse);
  },
  post: <T = any>(url: string, body?: unknown) => api.send<T>('POST', url, body),
  patch: <T = any>(url: string, body?: unknown) => api.send<T>('PATCH', url, body),
  put: <T = any>(url: string, body?: unknown) => api.send<T>('PUT', url, body),
  del: <T = any>(url: string) => api.send<T>('DELETE', url),
  /** A delete that carries the reason for it. The reason is stored with the entry in the history. */
  delWithReason: <T = any>(url: string, reason: string): Promise<T> =>
    fetch(`/api${url}`, { method: 'DELETE', credentials: 'same-origin', headers: { ...HEAD, 'content-type': 'application/json', 'x-change-reason': encodeURIComponent(reason) }, body: '{}' }).then(parse),
  upload: <T = any>(url: string, file: File): Promise<T> => {
    const form = new FormData();
    form.append('file', file);
    return fetch(`/api${url}`, { method: 'POST', credentials: 'same-origin', headers: HEAD, body: form }).then(parse);
  },
};

/** POST that answers with server-sent events. Calls onEvent for each one. */
export async function stream(url: string, body: unknown, onEvent: (event: string, data: any) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`/api${url}`, { method: 'POST', credentials: 'same-origin', headers: { ...HEAD, 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) { await parse(res); return; }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length) { try { onEvent(event, JSON.parse(data.join('\n'))); } catch { /* skip a malformed event */ } }
    }
  }
}
