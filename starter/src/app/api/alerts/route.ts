import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import type { AlertListResponse, AlertSeverity, AlertStatus, AlertView } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * STARTER BOTTLENECK (REQ-01, REQ-02):
 * Scans all alerts without indexes and executes N+1 queries to look up service_name and span route per alert.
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

    const allAlerts = db.prepare('SELECT * FROM alerts').all() as Array<Record<string, unknown>>;

    let targetServiceId: number | null = null;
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
      targetServiceId = Number(svcRow.service_id);
    }

    const filtered = allAlerts
      .filter((a) => {
        if (targetServiceId !== null && Number(a.service_id) !== targetServiceId) return false;
        if (status && status !== 'ALL' && String(a.status) !== status) return false;
        if (severity && severity !== 'ALL' && String(a.severity) !== severity) return false;
        return true;
      })
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);

    // STARTER BOTTLENECK: N+1 per alert
    const items: AlertView[] = [];
    for (const row of pageRows) {
      const svc = db
        .prepare('SELECT service_name FROM services WHERE service_id = ?')
        .get(Number(row.service_id)) as { service_name: string } | undefined;
      const span = db
        .prepare('SELECT route FROM spans WHERE span_id = ?')
        .get(String(row.span_id)) as { route: string } | undefined;

      items.push({
        alertId: String(row.alert_id),
        spanId: String(row.span_id),
        serviceId: Number(row.service_id),
        serviceName: svc?.service_name || 'unknown',
        route: span?.route || '/',
        severity: String(row.severity) as AlertSeverity,
        ruleName: String(row.rule_name),
        status: String(row.status) as AlertStatus,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      });
    }

    const summary = {
      total,
      openCount: filtered.filter((a) => String(a.status) === 'OPEN').length,
      acknowledgedCount: filtered.filter((a) => String(a.status) === 'ACKNOWLEDGED').length,
      resolvedCount: filtered.filter((a) => String(a.status) === 'RESOLVED').length,
      criticalOpenCount: filtered.filter((a) => String(a.status) === 'OPEN' && String(a.severity) === 'CRITICAL').length,
    };

    return NextResponse.json({
      items,
      pagination: { page, pageSize, total, totalPages },
      summary,
    } satisfies AlertListResponse);
  } catch (err) {
    return NextResponse.json(
      { error: 'ALERTS_LIST_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
