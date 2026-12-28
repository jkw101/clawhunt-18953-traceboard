import { NextResponse } from 'next/server';
import { getDatabaseHealthStats } from '@/lib/db';
import type { HealthResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const stats = getDatabaseHealthStats();
  const body: HealthResponse = {
    status: stats.ok ? 'ok' : 'degraded',
    database: {
      ok: stats.ok,
      engine: 'sqlite',
      totalSpans: stats.totalSpans,
      totalServices: stats.totalServices,
      totalAlerts: stats.totalAlerts,
    },
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(body, { status: stats.ok ? 200 : 503 });
}
