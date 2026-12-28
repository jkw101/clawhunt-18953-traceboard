const OVERVIEW_TTL_MS = 30_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const overviewCache = new Map<string, CacheEntry<unknown>>();

export function getCachedOverview<T>(key: string): T | null {
  const entry = overviewCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    overviewCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export function setCachedOverview<T>(key: string, value: T, ttlMs = OVERVIEW_TTL_MS): void {
  overviewCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateOverviewCache(): void {
  overviewCache.clear();
}
