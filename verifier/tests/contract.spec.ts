import { describe, it, expect } from 'vitest';

const APP_URL = process.env.TRACEBOARD_APP_URL || 'http://127.0.0.1:3200';
const CONTROL_URL = process.env.VERIFIER_CONTROL_URL || '';

async function apiJson(path: string, init?: RequestInit) {
  const start = performance.now();
  const res = await fetch(`${APP_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  const elapsedMs = performance.now() - start;
  const byteLength = Buffer.byteLength(text, 'utf8');
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text, elapsedMs, byteLength };
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx] ?? 0;
}

describe('TraceBoard Full-Stack Black-Box Correctness, Performance & Regression Suite', () => {
  let ingestedSpanId = '';
  let resolvedAlertId = '';

  // --- Smoke & Regression (REQ-05, REQ-07) ---

  it('T-01 [Smoke/Regression] GET /api/health reports healthy SQLite with 12,000 deterministic spans and 6 services', async () => {
    const res = await apiJson('/api/health');
    expect(res.status).toBe(200);
    expect(res.json?.status).toBe('ok');
    expect(res.json?.database?.ok).toBe(true);
    expect(res.json?.database?.totalSpans).toBe(12000);
    expect(res.json?.database?.totalServices).toBe(6);
    expect(res.json?.database?.totalAlerts).toBeGreaterThan(300);
  });

  it('T-02 [Smoke/UI] Home page SSR renders TraceBoard dashboard with all filters and /favicon.ico returns 200', async () => {
    const res = await fetch(`${APP_URL}/`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('TraceBoard');
    expect(html).toContain('payment-router');
    expect(html).toContain('ACKNOWLEDGED');
    expect(html).toContain('RESOLVED');
    expect(html).not.toContain('__next_error__');

    const fav = await fetch(`${APP_URL}/favicon.ico`);
    expect(fav.status).toBe(200);
  });

  it('T-03 [Regression] On-demand span detail returns full diagnostic payloadBlob and 404 fast-fails (<200ms)', async () => {
    const detail = await apiJson('/api/spans/SPAN-00001');
    expect(detail.status).toBe(200);
    expect(detail.elapsedMs).toBeLessThan(200);
    expect(detail.json.span.spanId).toBe('SPAN-00001');
    expect(typeof detail.json.span.payloadBlob).toBe('string');
    expect(detail.json.span.payloadBlob.length).toBeGreaterThan(400);
    expect(detail.json.span.attributes).toBeTruthy();
    expect(Array.isArray(detail.json.span.tags)).toBe(true);

    const missing = await apiJson('/api/spans/SPAN-99999');
    expect(missing.status).toBe(404);
    expect(missing.elapsedMs).toBeLessThan(200);
  });

  // --- N+1 Elimination & Indexed Spans Query Performance (REQ-01, REQ-02) ---

  it('T-04 [REQ-01/REQ-02] Spans list pagination and multi-condition filters return accurate non-overlapping results', async () => {
    const p1 = await apiJson('/api/spans?page=1&pageSize=25');
    const p2 = await apiJson('/api/spans?page=2&pageSize=25');
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.json.pagination).toEqual({ page: 1, pageSize: 25, total: 12000, totalPages: 480 });
    expect(p1.json.items.length).toBe(25);
    expect(p2.json.items.length).toBe(25);

    const combined = new Set([...p1.json.items, ...p2.json.items].map((i: any) => i.spanId));
    expect(combined.size).toBe(50);

    const filtered = await apiJson('/api/spans?service=payment-router&errorsOnly=true&minDurationMs=250&page=1&pageSize=25');
    expect(filtered.status).toBe(200);
    expect(filtered.json.items.length).toBeGreaterThan(0);
    for (const item of filtered.json.items) {
      expect(item.serviceName).toBe('payment-router');
      expect(item.isError).toBe(true);
      expect(item.durationMs).toBeGreaterThanOrEqual(250);
      expect(typeof item.alertCount).toBe('number');
    }

    const unknownSvc = await apiJson('/api/spans?service=nonexistent-svc&page=1&pageSize=25');
    expect(unknownSvc.status).toBe(200);
    expect(unknownSvc.json.pagination.total).toBe(0);
    expect(unknownSvc.json.items.length).toBe(0);
  });

  it('T-05 [REQ-01/REQ-02/Perf] Indexed spans queries meet P95 < 45ms latency budget across 15 filtered calls', async () => {
    // Warm up SQLite page cache
    await apiJson('/api/spans?page=1&pageSize=25');

    const queries = [
      '/api/spans?page=1&pageSize=25',
      '/api/spans?page=15&pageSize=25',
      '/api/spans?service=payment-router&errorsOnly=true&page=1&pageSize=25',
      '/api/spans?service=order-engine&minDurationMs=300&page=1&pageSize=25',
      '/api/spans?service=api-gateway&page=5&pageSize=25',
    ];
    const timings: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const res = await apiJson(queries[i % queries.length]);
      expect(res.status).toBe(200);
      timings.push(res.elapsedMs);
    }
    const p95Ms = p95(timings);
    expect(p95Ms).toBeLessThan(45);
  });

  // --- Slim Response Payload Budget (REQ-03) ---

  it('T-06 [REQ-03] Spans list omits heavy payloadBlob/tagsJson and keeps 25-row JSON response < 12 KB', async () => {
    const res = await apiJson('/api/spans?page=1&pageSize=25');
    expect(res.status).toBe(200);
    expect(res.json.items.length).toBe(25);
    expect(res.byteLength).toBeLessThan(12000);
    for (const item of res.json.items) {
      expect(item.payloadBlob).toBeUndefined();
      expect(item.tagsJson).toBeUndefined();
    }
  });

  it('T-07 [REQ-03] Larger 50-row spans page remains < 24 KB while detail endpoint serves full payloadBlob', async () => {
    const res = await apiJson('/api/spans?page=1&pageSize=50');
    expect(res.status).toBe(200);
    expect(res.json.items.length).toBe(50);
    expect(res.byteLength).toBeLessThan(24000);

    const firstId = res.json.items[0].spanId;
    const detail = await apiJson(`/api/spans/${encodeURIComponent(firstId)}`);
    expect(detail.status).toBe(200);
    expect(detail.json.span.payloadBlob.length).toBeGreaterThan(400);
  });

  // --- Alerts Indexed Join & Filtered Summary (REQ-01, REQ-02, REQ-05) ---

  it('T-08 [REQ-01/REQ-05] Alerts endpoint joins service/route accurately and aligns filtered summary with pagination', async () => {
    const res = await apiJson('/api/alerts?status=OPEN&severity=CRITICAL&page=1&pageSize=20');
    expect(res.status).toBe(200);
    expect(res.json.items.length).toBeGreaterThan(0);
    expect(res.json.summary.total).toBe(res.json.pagination.total);
    expect(res.json.summary.openCount).toBe(res.json.pagination.total);
    expect(res.json.summary.acknowledgedCount).toBe(0);
    expect(res.json.summary.resolvedCount).toBe(0);
    for (const item of res.json.items) {
      expect(item.status).toBe('OPEN');
      expect(item.severity).toBe('CRITICAL');
      expect(item.serviceName).not.toBe('unknown');
      expect(item.route.startsWith('/')).toBe(true);
    }
  });

  it('T-09 [REQ-01/REQ-02/Perf] Indexed alerts queries meet P95 < 35ms latency budget across 15 filtered calls', async () => {
    await apiJson('/api/alerts?status=OPEN&page=1&pageSize=20');

    const queries = [
      '/api/alerts?status=OPEN&page=1&pageSize=20',
      '/api/alerts?status=OPEN&severity=CRITICAL&page=1&pageSize=20',
      '/api/alerts?service=payment-router&status=OPEN&page=1&pageSize=20',
      '/api/alerts?status=RESOLVED&page=1&pageSize=20',
      '/api/alerts?page=1&pageSize=20',
    ];
    const timings: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const res = await apiJson(queries[i % queries.length]);
      expect(res.status).toBe(200);
      timings.push(res.elapsedMs);
    }
    expect(p95(timings)).toBeLessThan(35);
  });

  // --- Overview Aggregation Caching & Immediate Invalidation (REQ-04) ---

  it('T-10 [REQ-04/Perf] Overview metrics cold call < 120ms and 10 warm cached calls achieve P95 < 20ms', async () => {
    const cold = await apiJson('/api/metrics/overview');
    expect(cold.status).toBe(200);
    expect(cold.elapsedMs).toBeLessThan(120);
    expect(cold.json.totals.totalSpans).toBe(12000);
    expect(cold.json.services.length).toBe(6);
    const sumSvcSpans = cold.json.services.reduce((acc: number, s: any) => acc + s.totalSpans, 0);
    expect(sumSvcSpans).toBe(12000);

    const warmTimings: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const w = await apiJson('/api/metrics/overview');
      expect(w.status).toBe(200);
      expect(w.json.totals.totalSpans).toBe(12000);
      warmTimings.push(w.elapsedMs);
    }
    expect(p95(warmTimings)).toBeLessThan(20);
  });

  it('T-11 [REQ-04/REQ-05] Overview metrics strictly reflect service and windowHours filters', async () => {
    const bySvc = await apiJson('/api/metrics/overview?service=payment-router');
    expect(bySvc.status).toBe(200);
    expect(bySvc.json.services.length).toBe(1);
    expect(bySvc.json.services[0].serviceName).toBe('payment-router');
    expect(bySvc.json.totals.totalSpans).toBe(bySvc.json.services[0].totalSpans);
    expect(bySvc.json.totals.totalSpans).toBeLessThan(12000);
    expect(bySvc.json.totals.openAlerts).toBe(bySvc.json.services[0].openAlerts);

    const emptySvc = await apiJson('/api/metrics/overview?service=unknown-svc');
    expect(emptySvc.status).toBe(200);
    expect(emptySvc.json.totals.totalSpans).toBe(0);
    expect(emptySvc.json.services.length).toBe(0);

    const win24 = await apiJson('/api/metrics/overview?windowHours=24');
    const win168 = await apiJson('/api/metrics/overview?windowHours=168');
    expect(win24.status).toBe(200);
    expect(win168.status).toBe(200);
    expect(win24.json.totals.totalSpans).toBeGreaterThan(0);
    expect(win24.json.totals.totalSpans).toBeLessThan(win168.json.totals.totalSpans);
  });

  it('T-12 [REQ-04] PATCH /api/alerts/[alertId] immediately invalidates cached overview openAlerts count', async () => {
    const badStatus = await apiJson('/api/alerts/ALERT-0001', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'INVALID_STATE' }),
    });
    expect(badStatus.status).toBe(400);

    const missing = await apiJson('/api/alerts/ALERT-9999', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'RESOLVED' }),
    });
    expect(missing.status).toBe(404);

    // Prime overview cache
    const beforeOverview = await apiJson('/api/metrics/overview');
    const openBefore = beforeOverview.json.totals.openAlerts;
    expect(openBefore).toBeGreaterThan(0);

    const openAlerts = await apiJson('/api/alerts?status=OPEN&page=1&pageSize=5');
    resolvedAlertId = openAlerts.json.items[0].alertId;
    expect(resolvedAlertId).toBeTruthy();

    const patch = await apiJson(`/api/alerts/${encodeURIComponent(resolvedAlertId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'RESOLVED' }),
    });
    expect(patch.status).toBe(200);
    expect(patch.json.status).toBe('RESOLVED');

    // Must reflect decrement immediately without stale cache
    const afterOverview = await apiJson('/api/metrics/overview');
    expect(afterOverview.status).toBe(200);
    expect(afterOverview.json.totals.openAlerts).toBe(openBefore - 1);
  });

  it('T-13 [REQ-04] POST /api/spans validates input and immediately invalidates both global and service overview caches', async () => {
    const bad = await apiJson('/api/spans', {
      method: 'POST',
      body: JSON.stringify({ serviceName: 'payment-router', route: '/v1/x', statusCode: 999, durationMs: -1 }),
    });
    expect(bad.status).toBe(400);

    const missingSvc = await apiJson('/api/spans', {
      method: 'POST',
      body: JSON.stringify({ serviceName: 'ghost-svc', route: '/v1/x', statusCode: 500, durationMs: 100 }),
    });
    expect(missingSvc.status).toBe(404);

    // Prime both global and service-scoped caches
    const beforeGlobal = await apiJson('/api/metrics/overview');
    const beforePay = await apiJson('/api/metrics/overview?service=payment-router');

    const created = await apiJson('/api/spans', {
      method: 'POST',
      body: JSON.stringify({
        serviceName: 'payment-router',
        route: '/v1/payments/charge',
        httpMethod: 'POST',
        statusCode: 503,
        durationMs: 1250,
        tags: ['critical', 'verifier-live'],
      }),
    });
    expect(created.status).toBe(201);
    ingestedSpanId = created.json.spanId;
    expect(ingestedSpanId).toBeTruthy();

    const afterGlobal = await apiJson('/api/metrics/overview');
    const afterPay = await apiJson('/api/metrics/overview?service=payment-router');

    expect(afterGlobal.json.totals.totalSpans).toBe(beforeGlobal.json.totals.totalSpans + 1);
    expect(afterGlobal.json.totals.errorSpans).toBe(beforeGlobal.json.totals.errorSpans + 1);
    expect(afterPay.json.totals.totalSpans).toBe(beforePay.json.totals.totalSpans + 1);
    expect(afterPay.json.totals.errorSpans).toBe(beforePay.json.totals.errorSpans + 1);
  });

  // --- Search, Pagination Edge Cases, Concurrency & State Cycle (REQ-05, REQ-07) ---

  it('T-14 [REQ-05/Perf] Route/keyword search returns exact matching spans within < 60ms', async () => {
    const res = await apiJson('/api/spans?q=/v1/payments/charge&page=1&pageSize=25');
    expect(res.status).toBe(200);
    expect(res.elapsedMs).toBeLessThan(60);
    expect(res.json.items.length).toBeGreaterThan(0);
    for (const item of res.json.items) {
      expect(item.route).toContain('/v1/payments/charge');
    }
  });

  it('T-15 [REQ-05] Handles out-of-range page and oversized pageSize clamp cleanly', async () => {
    const oob = await apiJson('/api/spans?page=9999&pageSize=25');
    expect(oob.status).toBe(200);
    expect(oob.json.items).toEqual([]);
    expect(oob.json.pagination.total).toBeGreaterThanOrEqual(12001);

    const clamped = await apiJson('/api/spans?page=1&pageSize=250');
    expect(clamped.status).toBe(200);
    expect(clamped.json.pagination.pageSize).toBeLessThanOrEqual(100);
    expect(clamped.json.items.length).toBeLessThanOrEqual(100);
  });

  it('T-16 [Concurrency] Handles concurrent mixed reads and span writes without SQLITE_BUSY or stale counts', async () => {
    const before = await apiJson('/api/metrics/overview');
    const beforeTotal = before.json.totals.totalSpans;

    const tasks = [
      apiJson('/api/metrics/overview'),
      apiJson('/api/spans?page=1&pageSize=25'),
      apiJson('/api/alerts?status=OPEN&page=1&pageSize=20'),
      apiJson('/api/spans', {
        method: 'POST',
        body: JSON.stringify({ serviceName: 'order-engine', route: '/v1/orders/create', statusCode: 201, durationMs: 42 }),
      }),
      apiJson('/api/spans?service=payment-router&errorsOnly=true&page=1&pageSize=25'),
      apiJson('/api/spans', {
        method: 'POST',
        body: JSON.stringify({ serviceName: 'search-index', route: '/v1/search/query', statusCode: 500, durationMs: 880 }),
      }),
      apiJson('/api/metrics/overview?service=order-engine'),
      apiJson('/api/health'),
    ];

    const results = await Promise.all(tasks);
    for (const r of results) {
      expect(r.status).toBeLessThan(500);
    }

    const after = await apiJson('/api/metrics/overview');
    expect(after.json.totals.totalSpans).toBe(beforeTotal + 2);
  });

  it('T-17 [REQ-04/REQ-05] Full alert lifecycle OPEN -> ACKNOWLEDGED -> RESOLVED -> OPEN keeps overview openAlerts exact', async () => {
    const list = await apiJson('/api/alerts?status=OPEN&page=1&pageSize=5');
    const alertId = list.json.items[0].alertId;
    const baseOpen = (await apiJson('/api/metrics/overview')).json.totals.openAlerts;

    await apiJson(`/api/alerts/${encodeURIComponent(alertId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'ACKNOWLEDGED' }) });
    expect((await apiJson('/api/metrics/overview')).json.totals.openAlerts).toBe(baseOpen - 1);

    await apiJson(`/api/alerts/${encodeURIComponent(alertId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'RESOLVED' }) });
    expect((await apiJson('/api/metrics/overview')).json.totals.openAlerts).toBe(baseOpen - 1);

    await apiJson(`/api/alerts/${encodeURIComponent(alertId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'OPEN' }) });
    expect((await apiJson('/api/metrics/overview')).json.totals.openAlerts).toBe(baseOpen);
  });

  // --- Process-Restart SQLite Durability (REQ-05) ---

  it('T-18 [Durability] Preserves ingested spans and alert mutations across a real Next.js process restart', async () => {
    expect(
      CONTROL_URL,
      'T-18 requires VERIFIER_CONTROL_URL to execute a real server restart (run via npm --prefix verifier run test:solution)'
    ).toBeTruthy();

    const beforeRestartOverview = await apiJson('/api/metrics/overview');
    const expectedTotalSpans = beforeRestartOverview.json.totals.totalSpans;
    const expectedOpenAlerts = beforeRestartOverview.json.totals.openAlerts;

    const restartRes = await fetch(`${CONTROL_URL}/restart-app`, { method: 'POST' });
    expect(restartRes.status).toBe(200);

    const detail = await apiJson(`/api/spans/${encodeURIComponent(ingestedSpanId)}`);
    expect(detail.status).toBe(200);
    expect(detail.json.span.spanId).toBe(ingestedSpanId);

    const resolvedList = await apiJson('/api/alerts?status=RESOLVED&page=1&pageSize=100');
    expect(resolvedList.json.items.some((a: any) => a.alertId === resolvedAlertId)).toBe(true);

    const afterRestartOverview = await apiJson('/api/metrics/overview');
    expect(afterRestartOverview.status).toBe(200);
    expect(afterRestartOverview.json.totals.totalSpans).toBe(expectedTotalSpans);
    expect(afterRestartOverview.json.totals.openAlerts).toBe(expectedOpenAlerts);
  });
});
