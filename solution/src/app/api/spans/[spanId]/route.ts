import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import type { AlertSeverity, AlertStatus, AlertView, SpanDetailResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ spanId: string }> }
) {
  try {
    const { spanId } = await context.params;
    const db = getDb();

    const row = db
      .prepare(
        `SELECT s.span_id, s.trace_id, s.service_id, sv.service_name, s.route, s.http_method,
                s.status_code, s.duration_ms, s.is_error, s.started_at, s.payload_blob, s.tags_json
         FROM spans s
         JOIN services sv ON sv.service_id = s.service_id
         WHERE s.span_id = ?`
      )
      .get(spanId) as Record<string, unknown> | undefined;

    if (!row) {
      return NextResponse.json(
        { error: 'SPAN_NOT_FOUND', message: `Span ${spanId} not found` },
        { status: 404 }
      );
    }

    const rawAlerts = db
      .prepare(
        `SELECT a.alert_id, a.span_id, a.service_id, sv.service_name, s.route,
                a.severity, a.rule_name, a.status, a.created_at, a.updated_at
         FROM alerts a
         JOIN services sv ON sv.service_id = a.service_id
         JOIN spans s ON s.span_id = a.span_id
         WHERE a.span_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(spanId) as Array<Record<string, unknown>>;

    const alerts: AlertView[] = rawAlerts.map((a) => ({
      alertId: String(a.alert_id),
      spanId: String(a.span_id),
      serviceId: Number(a.service_id),
      serviceName: String(a.service_name),
      route: String(a.route),
      severity: String(a.severity) as AlertSeverity,
      ruleName: String(a.rule_name),
      status: String(a.status) as AlertStatus,
      createdAt: String(a.created_at),
      updatedAt: String(a.updated_at),
    }));

    const payloadBlob = String(row.payload_blob);
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(payloadBlob) as Record<string, unknown>;
    } catch {
      attributes = {};
    }

    let tags: string[] = [];
    try {
      tags = JSON.parse(String(row.tags_json)) as string[];
    } catch {
      tags = [];
    }

    const body: SpanDetailResponse = {
      span: {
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
        alertCount: alerts.length,
        payloadBlob,
        attributes,
        tags,
      },
      alerts,
    };

    return NextResponse.json(body);
  } catch (err) {
    return NextResponse.json(
      { error: 'SPAN_DETAIL_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
