import type { DatabaseSync } from 'node:sqlite';

export const SEED_SPAN_COUNT = 12000;
export const REFERENCE_END_ISO = '2026-12-28T00:00:00.000Z';

const SERVICES = [
  { id: 1, name: 'api-gateway', tier: 'edge', routes: ['/v1/gateway/auth', '/v1/gateway/proxy', '/v1/gateway/session'] },
  { id: 2, name: 'order-engine', tier: 'core', routes: ['/v1/orders/create', '/v1/orders/list', '/v1/orders/cancel'] },
  { id: 3, name: 'payment-router', tier: 'critical', routes: ['/v1/payments/charge', '/v1/payments/refund', '/v1/payments/ledger'] },
  { id: 4, name: 'inventory-sync', tier: 'core', routes: ['/v1/inventory/reserve', '/v1/inventory/release', '/v1/inventory/stock'] },
  { id: 5, name: 'notify-worker', tier: 'async', routes: ['/v1/notify/dispatch', '/v1/notify/webhook', '/v1/notify/digest'] },
  { id: 6, name: 'search-index', tier: 'query', routes: ['/v1/search/query', '/v1/search/suggest', '/v1/search/reindex'] },
];

const METHODS = ['GET', 'POST', 'PUT', 'PATCH'];
const ALERT_RULES = [
  'HighLatencyP95Breach',
  'Upstream5xxSpike',
  'DownstreamTimeoutBurst',
  'ConnectionPoolExhausted',
];

function createMulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPayloadBlob(
  spanId: string,
  serviceName: string,
  route: string,
  statusCode: number,
  durationMs: number,
  idx: number
): string {
  const breadcrumbs = Array.from({ length: 8 }, (_, b) => ({
    step: b + 1,
    component: `${serviceName}.stage_${b + 1}`,
    elapsedMs: Math.max(1, Math.round((durationMs / 8) * (b + 1))),
    detail: `Synthetic trace breadcrumb #${b + 1} for ${spanId} route=${route} partition=p${(idx + b) % 16}`,
  }));

  return JSON.stringify({
    spanId,
    service: serviceName,
    route,
    statusCode,
    durationMs,
    region: idx % 2 === 0 ? 'us-west-2' : 'us-east-1',
    nodeHost: `worker-node-${String((idx % 24) + 1).padStart(2, '0')}.internal`,
    buildVersion: `2026.12.${(idx % 9) + 1}`,
    headers: {
      'x-request-region': idx % 2 === 0 ? 'us-west-2' : 'us-east-1',
      'x-client-sdk': 'traceboard-synthetic-agent/1.4.0',
      'x-retry-budget': String(idx % 4),
    },
    breadcrumbs,
  });
}

export function seedDatabaseIfEmpty(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM spans').get() as { cnt: number };
  if (existing && Number(existing.cnt) > 0) {
    return;
  }

  const rand = createMulberry32(18953);
  const endMs = Date.parse(REFERENCE_END_ISO);
  const windowMs = 7 * 24 * 3600 * 1000;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertService = db.prepare(
      'INSERT OR IGNORE INTO services (service_id, service_name, tier) VALUES (?, ?, ?)'
    );
    for (const svc of SERVICES) {
      insertService.run(svc.id, svc.name, svc.tier);
    }

    const insertSpan = db.prepare(
      `INSERT INTO spans
        (span_id, trace_id, service_id, route, http_method, status_code, duration_ms, is_error, started_at, payload_blob, tags_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const insertAlert = db.prepare(
      `INSERT INTO alerts
        (alert_id, span_id, service_id, severity, rule_name, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let alertSeq = 0;

    for (let i = 1; i <= SEED_SPAN_COUNT; i += 1) {
      const svc = SERVICES[Math.floor(rand() * SERVICES.length)];
      const route = svc.routes[Math.floor(rand() * svc.routes.length)];
      const method = METHODS[Math.floor(rand() * METHODS.length)];

      const errRoll = rand();
      let statusCode = 200;
      let isError = 0;
      if (errRoll < 0.035) {
        statusCode = 500;
        isError = 1;
      } else if (errRoll < 0.065) {
        statusCode = 503;
        isError = 1;
      } else if (errRoll < 0.095) {
        statusCode = 502;
        isError = 1;
      } else if (errRoll < 0.13) {
        statusCode = 400;
      } else if (errRoll < 0.16) {
        statusCode = 404;
      } else if (errRoll < 0.25) {
        statusCode = 201;
      }

      const slowRoll = rand();
      let durationMs: number;
      if (isError === 1 || slowRoll < 0.08) {
        durationMs = 260 + Math.floor(rand() * 1400);
      } else if (slowRoll < 0.28) {
        durationMs = 95 + Math.floor(rand() * 180);
      } else {
        durationMs = 12 + Math.floor(rand() * 85);
      }

      // Distribute deterministically across 7 days; newest spans at end of loop
      const offsetMs = Math.floor(((SEED_SPAN_COUNT - i) / SEED_SPAN_COUNT) * windowMs + rand() * 30000);
      const startedAt = new Date(endMs - offsetMs).toISOString();

      const spanId = `SPAN-${String(i).padStart(5, '0')}`;
      const traceId = `TRC-${String(Math.floor((i - 1) / 3) + 1).padStart(5, '0')}`;
      const payloadBlob = buildPayloadBlob(spanId, svc.name, route, statusCode, durationMs, i);
      const tagsJson = JSON.stringify([svc.tier, isError ? 'error' : 'ok', durationMs >= 500 ? 'slow' : 'normal']);

      insertSpan.run(
        spanId,
        traceId,
        svc.id,
        route,
        method,
        statusCode,
        durationMs,
        isError,
        startedAt,
        payloadBlob,
        tagsJson
      );

      // Attach deterministic alerts to ~3% of spans (360 alerts on error/slow spans)
      if ((isError === 1 && i % 4 === 0) || (durationMs >= 1000 && i % 11 === 0)) {
        alertSeq += 1;
        const alertId = `ALERT-${String(alertSeq).padStart(4, '0')}`;
        const severity = isError === 1 && durationMs >= 700 ? 'CRITICAL' : isError === 1 ? 'WARN' : 'INFO';
        const ruleName = ALERT_RULES[alertSeq % ALERT_RULES.length];
        const statusRoll = alertSeq % 5;
        const status = statusRoll <= 2 ? 'OPEN' : statusRoll === 3 ? 'ACKNOWLEDGED' : 'RESOLVED';
        insertAlert.run(alertId, spanId, svc.id, severity, ruleName, status, startedAt, startedAt);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
