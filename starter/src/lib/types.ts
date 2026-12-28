export type AlertSeverity = 'INFO' | 'WARN' | 'CRITICAL';
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface ServiceSummary {
  serviceId: number;
  serviceName: string;
  tier: string;
  totalSpans: number;
  errorSpans: number;
  errorRate: number;
  avgDurationMs: number;
  p95DurationMs: number;
  openAlerts: number;
}

export interface SpanListItem {
  spanId: string;
  traceId: string;
  serviceId: number;
  serviceName: string;
  route: string;
  httpMethod: string;
  statusCode: number;
  durationMs: number;
  isError: boolean;
  startedAt: string;
  alertCount: number;
  payloadBlob?: string;
  tagsJson?: string;
}

export interface SpanListResponse {
  items: SpanListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface AlertView {
  alertId: string;
  spanId: string;
  serviceId: number;
  serviceName: string;
  route: string;
  severity: AlertSeverity;
  ruleName: string;
  status: AlertStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AlertListResponse {
  items: AlertView[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: {
    total: number;
    openCount: number;
    acknowledgedCount: number;
    resolvedCount: number;
    criticalOpenCount: number;
  };
}

export interface SpanDetailResponse {
  span: SpanListItem & {
    payloadBlob: string;
    attributes: Record<string, unknown>;
    tags: string[];
  };
  alerts: AlertView[];
}

export interface OverviewMetricsResponse {
  filter: {
    service: string | null;
    windowHours: number | null;
  };
  totals: {
    totalSpans: number;
    errorSpans: number;
    errorRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    openAlerts: number;
    criticalOpenAlerts: number;
  };
  services: ServiceSummary[];
  cacheMeta: {
    hit: boolean;
    generatedAt: string;
  };
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: {
    ok: boolean;
    engine: string;
    totalSpans: number;
    totalServices: number;
    totalAlerts: number;
  };
  timestamp: string;
}
