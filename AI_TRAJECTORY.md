# Engineering Optimization Trajectory (Multi-Round Profiling Summary)

> Note: Structured summary of the multi-round profiling and optimization trajectory from `starter/` to `solution/`.

## Round 1: Eliminating Full-Table Memory Scans & N+1 Queries (`REQ-01`, `REQ-02`)
- **Bottleneck**: `GET /api/spans` executed `SELECT * FROM spans` loading all 12,000 rows (~15 MB of diagnostic JSON blobs) into JS memory, followed by 2 extra queries per returned row (`services` + unindexed `alerts` count). `GET /api/alerts` similarly executed per-alert N+1 lookups.
- **Optimization**: Created composite and covering SQLite indexes (`idx_spans_started_at`, `idx_spans_service_error_started`, `idx_spans_service_started_dur`, `idx_spans_duration_started`, `idx_alerts_span_id`, `idx_alerts_status_severity_created`, `idx_alerts_service_status_sev`), pushed parameterized `WHERE`/`ORDER BY`/`LIMIT OFFSET` into SQLite, and replaced N+1 loops with SQL `JOIN` + indexed subqueries.
- **Result**: Filtered spans P95 dropped well under `45ms` and alerts P95 well under `35ms`.

## Round 2: Payload Projection & On-Demand Diagnostic Split (`REQ-03`)
- **Bottleneck**: Returning `payloadBlob` (~1.2 KB) and `tagsJson` on every list item inflated a 25-row page to > 40 KB.
- **Optimization**: Projected strictly the 11 slim columns needed by the table on `GET /api/spans`, keeping full diagnostic attributes exclusively on `GET /api/spans/[spanId]`.
- **Result**: 25-row response shrank to `< 12 KB` and 50-row response to `< 24 KB` while `T-03` confirmed on-demand detail parity.

## Round 3: Overview Aggregation Caching, Write Invalidation & Search Race Protection (`REQ-04`)
- **Bottleneck**: `GET /api/metrics/overview` ran 6 repeated full-table `SELECT *` scans with no caching; rapid typing in `[data-testid="span-search-input"]` allowed slow earlier requests to overwrite newer search results.
- **Optimization**: Replaced JS scans with SQL `GROUP BY` + lightweight 2-column duration index scan + keyed 30s TTL cache (`src/lib/cache.ts`), wired immediate `invalidateOverviewCache()` into `PATCH /api/alerts/[alertId]` and `POST /api/spans`, and added `AbortController` + monotonic sequence guard in `TraceBoardConsole.tsx`.
- **Result**: Warm overview P95 dropped well under `20ms` with zero stale counts on writes (`T-12`, `T-13`, `T-17`), and CDP Fetch delay injection (`UI-04`) verified stale search responses never overwrite active results.
