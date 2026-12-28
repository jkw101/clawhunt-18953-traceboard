# Design & Engineering Changelog

> Note: Structured engineering summary of benchmark architecture and optimization iterations (rather than raw terminal transcripts).

## Round 1 — Deterministic 12,000-Span Telemetry Dataset & Zero-Compile SQLite
- Built a deterministic Mulberry32 PRNG seeder (`src/lib/seed.ts`, fixed `seed = 18953`) generating 6 microservices, 12,000 spans with ~1.2 KB diagnostic `payload_blob` records, and ~360+ alerts in < 0.5s inside a single SQLite transaction.
- Selected Node.js built-in `node:sqlite` (`DatabaseSync`, Node >= 22.5) with `next@15.5.31` (`serverExternalPackages: ['node:sqlite']` + webpack externals) to guarantee clean-clone reproducibility across Windows/Linux/macOS with zero native C++ build failures.

## Round 2 — Starter Workspace with Measurable Full-Stack Bottlenecks
- Preserved complete working features in `starter/` (`/api/health`, `/favicon.ico`, on-demand `/api/spans/[spanId]`, alert status updates, span ingestion, full dashboard UI).
- Embedded 4 realistic, quantitatively measurable bottlenecks in `starter/`:
  1. N+1 query loops in `GET /api/spans` and `GET /api/alerts`.
  2. Missing secondary/composite indexes causing full-table `SELECT *` memory scans over 12,000 rows (~15 MB).
  3. Over-fetching ~1.2 KB `payloadBlob` + `tagsJson` on every span list item (~42 KB per 25-row page).
  4. Uncached repeated full-table overview scans in `GET /api/metrics/overview` and unguarded overlapping search fetches in `TraceBoardConsole.tsx`.

## Round 3 — Reference Optimization, Black-Box Benchmark Verifier, CDP Race Test & Mutants
- Added 7 composite/covering SQLite indexes in `solution/src/lib/db.ts` and pushed filtering, JOINs, and pagination into SQLite.
- Trimmed `GET /api/spans` to slim projections (< 12 KB for 25 rows, > 6x payload reduction) while preserving full diagnostics on `/api/spans/[spanId]`.
- Implemented keyed TTL overview caching (`solution/src/lib/cache.ts`) with immediate mutation invalidation on `PATCH /api/alerts/[alertId]` and `POST /api/spans`, plus `AbortController` + monotonic sequence guard in `solution/src/components/TraceBoardConsole.tsx`.
- Built 18 black-box correctness/latency/payload/durability tests (`verifier/tests/contract.spec.ts`), 8 headless Chrome/Edge CDP UI E2E tests (`verifier/scripts/run-ui-e2e.mjs`, including real CDP Fetch delay injection verifying search race protection), `PLAYTEST_RUBRIC.md`, and 4 anti-gaming mutants (`M1`–`M4`).
