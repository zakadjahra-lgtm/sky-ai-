/** An error that is safe to show to the end user (no secrets, no stack traces). */
export class ProviderError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

/** Replace any occurrence of a secret in `text` so keys can never leak via error messages. */
export function scrub(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('[redacted]');
  }
  return out;
}

const FRIENDLY = {
  400: 'The provider rejected the request',
  401: 'The provider rejected the API key (check your .env)',
  403: 'Access denied by the provider (check key permissions)',
  404: 'Model or endpoint not found (check the model name and base URL)',
  429: 'Rate limit or quota reached on the provider',
};

/**
 * fetch() wrapper used by every provider adapter.
 * Turns network failures and non-2xx answers into sanitized ProviderErrors.
 */
export async function upstream(url, init, secrets = []) {
  const timeout = AbortSignal.timeout(10 * 60 * 1000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    if (init.signal?.aborted) throw err; // client cancelled: let caller handle
    const code = err?.cause?.code || err?.name || 'network error';
    throw new ProviderError(502, scrub(`Could not reach the provider (${code})`, secrets));
  }

  if (!res.ok) {
    let detail = '';
    try {
      const raw = (await res.text()).slice(0, 2000);
      try {
        const j = JSON.parse(raw);
        detail = j?.error?.message || j?.message || (typeof j?.error === 'string' ? j.error : '');
      } catch {
        detail = raw;
      }
    } catch {
      /* ignore body read errors */
    }
    const base = FRIENDLY[res.status] || `Provider error (HTTP ${res.status})`;
    const msg = detail ? `${base}: ${String(detail).slice(0, 300)}` : base;
    throw new ProviderError(res.status === 401 || res.status === 403 ? 502 : res.status, scrub(msg, secrets));
  }
  return res;
}
