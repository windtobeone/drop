/**
 * Safe Web Storage wrappers + TTL-pruned delete-token registry.
 * Never throws in privacy-restricted WebViews, sandboxed iframes, or quota-full origins.
 */

export function safeGetLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage restrictions / quota errors
  }
}

export function safeGetSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetSession(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // ignore storage restrictions / quota errors
  }
}

export interface StoredDeleteToken {
  token: string;
  expiresAt: number; // epoch ms
}

const MAX_DELETE_TOKENS = 200;
const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function pruneDeleteTokens(
  map: Record<string, StoredDeleteToken>,
  nowMs = Date.now()
): Record<string, StoredDeleteToken> {
  const valid = Object.entries(map).filter(([, rec]) => rec.token && rec.expiresAt > nowMs);
  valid.sort((a, b) => b[1].expiresAt - a[1].expiresAt);
  const capped = valid.slice(0, MAX_DELETE_TOKENS);
  return Object.fromEntries(capped);
}

export function loadDeleteTokens(storageKey: string): Record<string, StoredDeleteToken> {
  const raw = safeGetLocal(storageKey);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const out: Record<string, StoredDeleteToken> = {};
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === 'string' && val) {
        // Backward compatibility with pre-TTL token format
        out[id] = { token: val, expiresAt: now + DEFAULT_TOKEN_TTL_MS };
      } else if (
        val &&
        typeof val === 'object' &&
        typeof (val as StoredDeleteToken).token === 'string' &&
        typeof (val as StoredDeleteToken).expiresAt === 'number'
      ) {
        out[id] = val as StoredDeleteToken;
      }
    }
    const pruned = pruneDeleteTokens(out, now);
    saveDeleteTokens(storageKey, pruned);
    return pruned;
  } catch {
    return {};
  }
}

export function saveDeleteTokens(
  storageKey: string,
  map: Record<string, StoredDeleteToken>
): void {
  const pruned = pruneDeleteTokens(map);
  safeSetLocal(storageKey, JSON.stringify(pruned));
}
