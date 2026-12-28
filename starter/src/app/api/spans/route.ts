import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import type { SpanListItem, SpanListResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * STARTER BOTTLENECKS (REQ-01, REQ-02, REQ-03):
 * 1. Loads ALL 12,000 rows (`SELECT *` including ~1.2KB payload_blob) into Node memory before filtering/slicing.
 * 2. Executes N+1 queries per returned span (`services` + unindexed `alerts` count).
 * 3. Returns bloated `payloadBlob` and `tagsJson` on every list item.
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const sp = req.nextUrl.searchParams;
    const page = Math.max(1, Number(sp.get('page') || 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') || 25) || 25));
    const service = (sp.get('service') || '').trim();
    const errorsOnly = sp.get('errorsOnly') === 'true';
    const minDurationMs = Math.max(0, Number(sp.get('minDurationMs') || 0) || 0);
    const q = (sp.get('q') || '').trim().toLowerCase();

    // STARTER BOTTLENECK: full table SELECT * into memory
    const allRows = db.prepare('SELECT * FROM spans').all() as Array<Record<string, unknown>>;

    // Resolve optional service filter via extra query
    let targetServiceId: number | null = null;
    if (service && service !== 'ALL') {
      const svcRow = db.prepare('SELECT service_id FROM services WHERE service_name = ?').get(service) as
        | { service_id: number }
        | undefined;
      if (!svcRow) {
        return NextResponse.json({
          items: [],
          pagination: { page, pageSize, total: 0, totalPages: 1 },
        } satisfies SpanListResponse);
      }
      targetServiceId = Number(svcRow.service_id);
    }

    const filtered = allRows
      .filter((row) => {
        if (targetServiceId !== null && Number(row.service_id) !== targetServiceId) return false;
        if (errorsOnly && Number(row.is_error) !== 1) return false;
        if (minDurationMs > 0 && Number(row.duration_ms) < minDurationMs) return false;
        if (q) {
          const hit =
            String(row.span_id).toLowerCase().includes(q) ||
            String(row.trace_id).toLowerCase().includes(q) ||
            String(row.route).toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);

    // STARTER BOTTLENECK: N+1 queries per row + returning bloated payload_blob
    const items: SpanListItem[] = [];
    for (const row of pageRows) {
      const svc = db
        .prepare('SELECT service_name FROM services WHERE service_id = ?')
        .get(Number(row.service_id)) as { service_name: string } | undefined;
      const alertRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM alerts WHERE span_id = ?')
        .get(String(row.span_id)) as { cnt: number };

      items.push({
        spanId: String(row.span_id),
        traceId: String(row.trace_id),
        serviceId: Number(row.service_id),
        serviceName: svc?.service_name || 'unknown',
        route: String(row.route),
        httpMethod: String(row.http_method),
        statusCode: Number(row.status_code),
        durationMs: Number(row.duration_ms),
        isError: Number(row.is_error) === 1,
        startedAt: String(row.started_at),
        alertCount: Number(alertRow?.cnt || 0),
        // STARTER BOTTLENECK: Over-fetching heavy diagnostic blobs on list endpoint
        payloadBlob: String(row.payload_blob),
        tagsJson: String(row.tags_json),
      });
    }

    return NextResponse.json({
      items,
      pagination: { page, pageSize, total, totalPages },
    } satisfies SpanListResponse);
  } catch (err) {
    return NextResponse.json(
      { error: 'SPANS_LIST_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const db = getDb();
    const body = (await req.json()) as {
      serviceName?: string;
      route?: string;
      httpMethod?: string;
      statusCode?: number;
      durationMs?: number;
      startedAt?: string;
      attributes?: Record<string, unknown>;
      tags?: string[];
    };

    const serviceName = String(body.serviceName || '').trim();
    const route = String(body.route || '').trim();
    const httpMethod = String(body.httpMethod || 'POST').trim().toUpperCase();
    const statusCode = Number(body.statusCode);
    const durationMs = Number(body.durationMs);

    if (
      !serviceName ||
      !route ||
      !Number.isInteger(statusCode) ||
      statusCode < 100 ||
      statusCode > 599 ||
      !Number.isInteger(durationMs) ||
      durationMs < 0
    ) {
      return NextResponse.json(
        { error: 'INVALID_SPAN', message: 'serviceName, route, valid statusCode, and non-negative integer durationMs are required' },
        { status: 400 }
      );
    }

    const svc = db
      .prepare('SELECT service_id, service_name FROM services WHERE service_name = ?')
      .get(serviceName) as { service_id: number; service_name: string } | undefined;

    if (!svc) {
      return NextResponse.json(
        { error: 'SERVICE_NOT_FOUND', message: `Unknown service: ${serviceName}` },
        { status: 404 }
      );
    }

    const spanId = `SPAN-LIVE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const traceId = `TRC-LIVE-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const isError = statusCode >= 500 ? 1 : 0;
    const startedAt = body.startedAt ? String(body.startedAt).trim() : new Date().toISOString();
    const payloadBlob = JSON.stringify({
      spanId,
      service: svc.service_name,
      route,
      statusCode,
      durationMs,
      attributes: body.attributes || {},
    });
    const tagsJson = JSON.stringify(Array.isArray(body.tags) ? body.tags : [isError ? 'error' : 'ok']);

    db.prepare(
      `INSERT INTO spans
        (span_id, trace_id, service_id, route, http_method, status_code, duration_ms, is_error, started_at, payload_blob, tags_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(spanId, traceId, svc.service_id, route, httpMethod, statusCode, durationMs, isError, startedAt, payloadBlob, tagsJson);

    return NextResponse.json(
      {
        spanId,
        traceId,
        serviceId: svc.service_id,
        serviceName: svc.service_name,
        route,
        httpMethod,
        statusCode,
        durationMs,
        isError: isError === 1,
        startedAt,
        alertCount: 0,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: 'SPAN_INGEST_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
