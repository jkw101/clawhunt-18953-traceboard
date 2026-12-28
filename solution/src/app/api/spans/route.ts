import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { invalidateOverviewCache } from '@/lib/cache';
import type { SpanListItem, SpanListResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Optimized spans list endpoint (REQ-01, REQ-02, REQ-03):
 * - Parameterized SQL filtering using composite indexes
 * - Single JOIN + indexed alert count subquery (eliminates N+1)
 * - Slim column projection (omits ~1.2KB payload_blob and tags_json; fetched on-demand via /api/spans/[spanId])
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
    const q = (sp.get('q') || '').trim();

    const whereParts: string[] = [];
    const params: Array<string | number> = [];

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
      whereParts.push('s.service_id = ?');
      params.push(Number(svcRow.service_id));
    }

    if (errorsOnly) {
      whereParts.push('s.is_error = 1');
    }

    if (minDurationMs > 0) {
      whereParts.push('s.duration_ms >= ?');
      params.push(minDurationMs);
    }

    if (q) {
      const like = `%${q}%`;
      whereParts.push('(s.span_id LIKE ? OR s.trace_id LIKE ? OR s.route LIKE ?)');
      params.push(like, like, like);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM spans s ${whereSql}`)
      .get(...params) as { total: number };
    const total = Number(countRow?.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;

    const rows = db
      .prepare(
        `SELECT s.span_id, s.trace_id, s.service_id, sv.service_name, s.route, s.http_method,
                s.status_code, s.duration_ms, s.is_error, s.started_at,
                (SELECT COUNT(*) FROM alerts a WHERE a.span_id = s.span_id) AS alert_count
         FROM spans s
         JOIN services sv ON sv.service_id = s.service_id
         ${whereSql}
         ORDER BY s.started_at DESC, s.span_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const items: SpanListItem[] = rows.map((row) => ({
      spanId: String(row.span_id),
      traceId: String(row.trace_id),
      serviceId: Number(row.service_id),
      serviceName: String(row.service_name),
      route: String(row.route),
      httpMethod: String(row.http_method),
      statusCode: Number(row.status_code),
      durationMs: Number(row.duration_ms),
      isError: Number(row.is_error) === 1,
      startedAt: String(row.started_at),
      alertCount: Number(row.alert_count || 0),
    }));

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

    // REQ-04: Invalidate overview aggregation cache immediately on write
    invalidateOverviewCache();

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
