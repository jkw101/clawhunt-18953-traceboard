import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getCachedOverview, setCachedOverview } from '@/lib/cache';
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
 * Optimized metrics overview endpoint (REQ-01, REQ-02, REQ-04):
 * - Keyed TTL cache invalidated immediately on span ingest / alert updates
 * - Single-pass SQL GROUP BY aggregations without loading payload_blob
 * - Covering index scan for exact P95 computation
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const serviceFilter = (sp.get('service') || '').trim();
    const rawWindow = sp.get('windowHours');
    const windowHours = rawWindow && Number(rawWindow) > 0 ? Number(rawWindow) : null;
    const normalizedService = serviceFilter && serviceFilter !== 'ALL' ? serviceFilter : null;

    const cacheKey = `${normalizedService || 'ALL'}::${windowHours ?? 'ALL'}`;
    const cached = getCachedOverview<OverviewMetricsResponse>(cacheKey);
    if (cached) {
      return NextResponse.json({
        ...cached,
        cacheMeta: {
          ...cached.cacheMeta,
          hit: true,
        },
      } satisfies OverviewMetricsResponse);
    }

    const db = getDb();
    const cutoffIso =
      windowHours !== null
        ? new Date(Date.parse(REFERENCE_END_ISO) - windowHours * 3600 * 1000).toISOString()
        : null;

    const allServices = db
      .prepare('SELECT service_id, service_name, tier FROM services ORDER BY service_id ASC')
      .all() as Array<{ service_id: number; service_name: string; tier: string }>;

    const targetServices = normalizedService
      ? allServices.filter((s) => s.service_name === normalizedService)
      : allServices;

    if (targetServices.length === 0) {
      const emptyPayload: OverviewMetricsResponse = {
        filter: { service: normalizedService, windowHours },
        totals: {
          totalSpans: 0,
          errorSpans: 0,
          errorRate: 0,
          avgDurationMs: 0,
          p95DurationMs: 0,
          openAlerts: 0,
          criticalOpenAlerts: 0,
        },
        services: [],
        cacheMeta: { hit: false, generatedAt: new Date().toISOString() },
      };
      setCachedOverview(cacheKey, emptyPayload);
      return NextResponse.json(emptyPayload);
    }

    const spanWhere: string[] = [];
    const spanParams: Array<string | number> = [];
    if (normalizedService) {
      spanWhere.push('service_id = ?');
      spanParams.push(targetServices[0].service_id);
    }
    if (cutoffIso) {
      spanWhere.push('started_at >= ?');
      spanParams.push(cutoffIso);
    }
    const spanWhereSql = spanWhere.length > 0 ? `WHERE ${spanWhere.join(' AND ')}` : '';

    const aggRows = db
      .prepare(
        `SELECT service_id,
                COUNT(*) AS total_spans,
                SUM(is_error) AS error_spans,
                SUM(duration_ms) AS sum_duration_ms
         FROM spans
         ${spanWhereSql}
         GROUP BY service_id`
      )
      .all(...spanParams) as Array<{
      service_id: number;
      total_spans: number;
      error_spans: number | null;
      sum_duration_ms: number | null;
    }>;

    const aggMap = new Map(aggRows.map((r) => [Number(r.service_id), r]));

    // Covering-index lightweight duration scan (only 2 integer columns, zero payload_blob IO)
    const durRows = db
      .prepare(`SELECT service_id, duration_ms FROM spans ${spanWhereSql} ORDER BY duration_ms ASC`)
      .all(...spanParams) as Array<{ service_id: number; duration_ms: number }>;

    const durBySvc = new Map<number, number[]>();
    const allDurations: number[] = [];
    for (const r of durRows) {
      const d = Number(r.duration_ms);
      allDurations.push(d);
      const sid = Number(r.service_id);
      let arr = durBySvc.get(sid);
      if (!arr) {
        arr = [];
        durBySvc.set(sid, arr);
      }
      arr.push(d);
    }

    const alertWhere = normalizedService ? 'WHERE status = ? AND service_id = ?' : 'WHERE status = ?';
    const alertParams: Array<string | number> = normalizedService
      ? ['OPEN', targetServices[0].service_id]
      : ['OPEN'];

    const alertRows = db
      .prepare(
        `SELECT service_id,
                COUNT(*) AS open_alerts,
                SUM(CASE WHEN severity = 'CRITICAL' THEN 1 ELSE 0 END) AS crit_alerts
         FROM alerts
         ${alertWhere}
         GROUP BY service_id`
      )
      .all(...alertParams) as Array<{ service_id: number; open_alerts: number; crit_alerts: number | null }>;

    const alertMap = new Map(alertRows.map((r) => [Number(r.service_id), r]));

    let totalSpans = 0;
    let errorSpans = 0;
    let totalDurationSum = 0;
    let openAlerts = 0;
    let criticalOpenAlerts = 0;

    const services: ServiceSummary[] = targetServices.map((svc) => {
      const agg = aggMap.get(svc.service_id);
      const al = alertMap.get(svc.service_id);
      const svcTotal = Number(agg?.total_spans || 0);
      const svcErrors = Number(agg?.error_spans || 0);
      const svcSum = Number(agg?.sum_duration_ms || 0);
      const svcOpen = Number(al?.open_alerts || 0);
      const svcCrit = Number(al?.crit_alerts || 0);

      totalSpans += svcTotal;
      errorSpans += svcErrors;
      totalDurationSum += svcSum;
      openAlerts += svcOpen;
      criticalOpenAlerts += svcCrit;

      return {
        serviceId: svc.service_id,
        serviceName: svc.service_name,
        tier: svc.tier,
        totalSpans: svcTotal,
        errorSpans: svcErrors,
        errorRate: svcTotal > 0 ? Math.round((svcErrors / svcTotal) * 10000) / 100 : 0,
        avgDurationMs: svcTotal > 0 ? Math.round((svcSum / svcTotal) * 10) / 10 : 0,
        p95DurationMs: computeP95(durBySvc.get(svc.service_id) || []),
        openAlerts: svcOpen,
      };
    });

    const payload: OverviewMetricsResponse = {
      filter: {
        service: normalizedService,
        windowHours,
      },
      totals: {
        totalSpans,
        errorSpans,
        errorRate: totalSpans > 0 ? Math.round((errorSpans / totalSpans) * 10000) / 100 : 0,
        avgDurationMs: totalSpans > 0 ? Math.round((totalDurationSum / totalSpans) * 10) / 10 : 0,
        p95DurationMs: computeP95(allDurations),
        openAlerts,
        criticalOpenAlerts,
      },
      services,
      cacheMeta: {
        hit: false,
        generatedAt: new Date().toISOString(),
      },
    };

    setCachedOverview(cacheKey, payload);
    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: 'OVERVIEW_ERROR', message: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
