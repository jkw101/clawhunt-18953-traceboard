/**
 * STARTER BOTTLENECK (REQ-04):
 * Aggregation cache is disabled in starter/; every overview request recomputes from scratch.
 */
export function getCachedOverview<T>(_key: string): T | null {
  return null;
}

export function setCachedOverview<T>(_key: string, _value: T): void {
  // No-op in starter
}

export function invalidateOverviewCache(): void {
  // No-op in starter
}
