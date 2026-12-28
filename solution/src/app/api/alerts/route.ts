import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import type { AlertListResponse, AlertSeverity, AlertStatus, AlertView } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Optimized alerts endpoint (REQ-01, REQ-02):
 * Uses composite indexes, single SQL JOIN for page items, and single SQL aggregate for filtered summary.
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const sp = req.nextUrl.searchParams;
    const page = Math.max(1, Number(sp.get('page') || 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') || 20) || 20));
    const status = (sp.get('status') || '').trim().toUpperCase();
    const severity = (sp.get('severity') || '').trim().toUpperCase();
    const service = (sp.get('service') || '').trim();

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
          summary: { total: 0, openCount: 0, acknowledgedCount: 0, resolvedCount: 0, criticalOpenCount: 0 },
        } satisfies AlertListResponse);
      }
      whereParts.push('a.service_id = ?');
      params.push(Number(svcRow.service_id));
    }

    if (status && status !== 'ALL') {
      whereParts.push('a.status = ?');
      params.push(status);
    }

    if (severity && severity !== 'ALL') {
      whereParts.push('a.severity = ?');
      params.push(severity);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    const agg = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN a.status = 'OPEN' THEN 1 ELSE 0 END) AS open_cnt,
                SUM(CASE WHEN a.status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END) AS ack_cnt,
                SUM(CASE WHEN a.status = 'RESOLVED' THEN 1 ELSE 0 END) AS res_cnt,
                SUM(CASE WHEN a.status = 'OPEN' AND a.severity = 'CRITICAL' THEN 1 ELSE 0 END) AS crit_open_cnt
         FROM alerts a
         ${whereSql}`
      )
      .get(...params) as Record<string, number | null>;

    const total = Number(agg?.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;

    const rows = db
      .prepare(
        `SELECT a.alert_id, a.span_id, a.service_id, sv.service_name, s.route,
                a.severity, a.rule_name, a.status, a.created_at, a.updated_at
         FROM alerts a
         JOIN services sv ON sv.service_id = a.service_id
         JOIN spans s ON s.span_id = a.span_id
         ${whereSql}
         ORDER BY a.created_at DESC, a.alert_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const items: AlertView[] = rows.map((row) => ({
      alertId: String(row.alert_id),
      spanId: String(row.span_id),
      serviceId: Number(row.service_id),
      serviceName: String(row.service_name),
      route: String(row.route),
      severity: String(row.severity) as AlertSeverity,
      ruleName: String(row.rule_name),
      status: String(row.status) as AlertStatus,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));

    return NextResponse.json({
      items,
      pagination: { page, pageSize, total, totalPages },
      summary: {
        total,
        openCount: Number(agg?.open_cnt || 0),
        acknowledgedCount: Number(agg?.ack_cnt || 0),
        resolvedCount: Number(agg?.res_cnt || 0),
        criticalOpenCount: Number(agg?.crit_open_cnt || 0),
      },
    } satisfies AlertListResponse);
  } catch (err) {
    return NextResponse.json(
      { error: 'ALERTS_LIST_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
