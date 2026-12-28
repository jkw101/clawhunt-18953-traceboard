import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { invalidateOverviewCache } from '@/lib/cache';
import type { AlertStatus } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_STATUSES = new Set<AlertStatus>(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ alertId: string }> }
) {
  try {
    const { alertId } = await context.params;
    const body = (await req.json()) as { status?: string };
    const nextStatus = String(body.status || '').trim().toUpperCase() as AlertStatus;

    if (!VALID_STATUSES.has(nextStatus)) {
      return NextResponse.json(
        { error: 'INVALID_STATUS', message: 'status must be one of OPEN, ACKNOWLEDGED, RESOLVED' },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db.prepare('SELECT alert_id FROM alerts WHERE alert_id = ?').get(alertId) as
      | { alert_id: string }
      | undefined;

    if (!existing) {
      return NextResponse.json(
        { error: 'ALERT_NOT_FOUND', message: `Alert ${alertId} not found` },
        { status: 404 }
      );
    }

    const updatedAt = new Date().toISOString();
    db.prepare('UPDATE alerts SET status = ?, updated_at = ? WHERE alert_id = ?').run(nextStatus, updatedAt, alertId);

    // REQ-04: Invalidate overview aggregation cache immediately on alert mutation
    invalidateOverviewCache();

    const updated = db
      .prepare(
        `SELECT a.alert_id, a.span_id, a.service_id, sv.service_name, s.route,
                a.severity, a.rule_name, a.status, a.created_at, a.updated_at
         FROM alerts a
         JOIN services sv ON sv.service_id = a.service_id
         JOIN spans s ON s.span_id = a.span_id
         WHERE a.alert_id = ?`
      )
      .get(alertId) as Record<string, unknown>;

    return NextResponse.json({
      alertId: String(updated.alert_id),
      spanId: String(updated.span_id),
      serviceId: Number(updated.service_id),
      serviceName: String(updated.service_name),
      route: String(updated.route),
      severity: String(updated.severity),
      ruleName: String(updated.rule_name),
      status: String(updated.status),
      createdAt: String(updated.created_at),
      updatedAt: String(updated.updated_at),
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'ALERT_UPDATE_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
