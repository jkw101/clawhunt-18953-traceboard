import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { REFERENCE_END_ISO } from '@/lib/seed';
import type { OverviewMetricsResponse, ServiceSummary } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function computeP95(sortedDurations: number[]): number {
  if (sortedDurations.length === 0) return 0;
  const idx = Math.min(sortedDurations.length - 1, Math.floor(sortedDurations.length * 0.95));
  return sortedDurations[idx];
}

/**
 * STARTER BOTTLENECK (REQ-01, REQ-02, REQ-04):
 * - No caching: recomputes every request from full `SELECT * FROM spans` (including 1.2KB payload_blob)
 * - Runs per-service N+1 scans over `spans` and `alerts` without composite indexes
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const sp = req.nextUrl.searchParams;
    const serviceFilter = (sp.get('service') || '').trim();
    const rawWindow = sp.get('windowHours');
    const windowHours = rawWindow && Number(rawWindow) > 0 ? Number(rawWindow) : null;

    const cutoffIso =
      windowHours !== null
        ? new Date(Date.parse(REFERENCE_END_ISO) - windowHours * 3600 * 1000).toISOString()
        : null;

    const allServices = db
      .prepare('SELECT service_id, service_name, tier FROM services ORDER BY service_id ASC')
      .all() as Array<{ service_id: number; service_name: string; tier: string }>;

    const targetServices =
      serviceFilter && serviceFilter !== 'ALL'
        ? allServices.filter((s) => s.service_name === serviceFilter)
        : allServices;

    // STARTER BOTTLENECK: repeatedly scans SELECT * FROM spans per service with no cache or index
    const services: ServiceSummary[] = [];
    const allMatchingDurations: number[] = [];
    let totalSpans = 0;
    let errorSpans = 0;
    let totalDurationSum = 0;
    let openAlerts = 0;
    let criticalOpenAlerts = 0;

    for (const svc of targetServices) {
      const svcSpans = (db.prepare('SELECT * FROM spans').all() as Array<Record<string, unknown>>).filter((r) => {
        if (Number(r.service_id) !== svc.service_id) return false;
        if (cutoffIso && String(r.started_at) < cutoffIso) return false;
        return true;
      });

      const durations = svcSpans.map((s) => Number(s.duration_ms)).sort((a, b) => a - b);
      const svcErrors = svcSpans.filter((s) => Number(s.is_error) === 1).length;
      const svcSum = durations.reduce((acc, d) => acc + d, 0);

      const svcAlerts = (db.prepare('SELECT * FROM alerts').all() as Array<Record<string, unknown>>).filter(
        (a) => Number(a.service_id) === svc.service_id && String(a.status) === 'OPEN'
      );
      const svcCrit = svcAlerts.filter((a) => String(a.severity) === 'CRITICAL').length;

      totalSpans += svcSpans.length;
      errorSpans += svcErrors;
      totalDurationSum += svcSum;
      openAlerts += svcAlerts.length;
      criticalOpenAlerts += svcCrit;
      for (const d of durations) allMatchingDurations.push(d);

      services.push({
        serviceId: svc.service_id,
        serviceName: svc.service_name,
        tier: svc.tier,
        totalSpans: svcSpans.length,
        errorSpans: svcErrors,
        errorRate: svcSpans.length > 0 ? Math.round((svcErrors / svcSpans.length) * 10000) / 100 : 0,
        avgDurationMs: svcSpans.length > 0 ? Math.round((svcSum / svcSpans.length) * 10) / 10 : 0,
        p95DurationMs: computeP95(durations),
        openAlerts: svcAlerts.length,
      });
    }

    allMatchingDurations.sort((a, b) => a - b);

    const payload: OverviewMetricsResponse = {
      filter: {
        service: serviceFilter && serviceFilter !== 'ALL' ? serviceFilter : null,
        windowHours,
      },
      totals: {
        totalSpans,
        errorSpans,
        errorRate: totalSpans > 0 ? Math.round((errorSpans / totalSpans) * 10000) / 100 : 0,
        avgDurationMs: totalSpans > 0 ? Math.round((totalDurationSum / totalSpans) * 10) / 10 : 0,
        p95DurationMs: computeP95(allMatchingDurations),
        openAlerts,
        criticalOpenAlerts,
      },
      services,
      cacheMeta: {
        hit: false,
        generatedAt: new Date().toISOString(),
      },
    };

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: 'OVERVIEW_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
