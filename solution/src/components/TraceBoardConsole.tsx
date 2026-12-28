'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AlertListResponse,
  AlertStatus,
  HealthResponse,
  OverviewMetricsResponse,
  SpanDetailResponse,
  SpanListResponse,
} from '@/lib/types';

function statusBadgeClass(status: string): string {
  if (status === 'RESOLVED' || status === 'OK') return 'tb-pill tb-pill-ok';
  if (status === 'CRITICAL' || status === 'OPEN' || status === 'ERROR') return 'tb-pill tb-pill-danger';
  if (status === 'WARN' || status === 'ACKNOWLEDGED') return 'tb-pill tb-pill-warn';
  return 'tb-pill tb-pill-info';
}

export default function TraceBoardConsole() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [overview, setOverview] = useState<OverviewMetricsResponse | null>(null);
  const [spansData, setSpansData] = useState<SpanListResponse | null>(null);
  const [alertsData, setAlertsData] = useState<AlertListResponse | null>(null);

  const [serviceFilter, setServiceFilter] = useState('ALL');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [spanPage, setSpanPage] = useState(1);

  const [alertStatusFilter, setAlertStatusFilter] = useState('OPEN');
  const [alertPage, setAlertPage] = useState(1);

  const [activeSpanId, setActiveSpanId] = useState<string | null>(null);
  const [spanDetail, setSpanDetail] = useState<SpanDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const spansAbortRef = useRef<AbortController | null>(null);
  const spansSeqRef = useRef(0);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) setHealth((await res.json()) as HealthResponse);
    } catch {
      setHealth(null);
    }
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (serviceFilter !== 'ALL') qs.set('service', serviceFilter);
      const res = await fetch(`/api/metrics/overview?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) setOverview((await res.json()) as OverviewMetricsResponse);
    } catch {
      setOverview(null);
    }
  }, [serviceFilter]);

  /**
   * Race-safe span loader (REQ-04):
   * Aborts superseded requests via AbortController and guards state updates with a monotonic sequence ID
   * so out-of-order stale search responses can never overwrite newer query results.
   */
  const loadSpans = useCallback(async () => {
    spansAbortRef.current?.abort();
    const controller = new AbortController();
    spansAbortRef.current = controller;
    const seq = ++spansSeqRef.current;

    try {
      const qs = new URLSearchParams();
      qs.set('page', String(spanPage));
      qs.set('pageSize', '25');
      if (serviceFilter !== 'ALL') qs.set('service', serviceFilter);
      if (errorsOnly) qs.set('errorsOnly', 'true');
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      const res = await fetch(`/api/spans?${qs.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok && seq === spansSeqRef.current) {
        const data = (await res.json()) as SpanListResponse;
        if (seq === spansSeqRef.current) {
          setSpansData(data);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
    }
  }, [spanPage, serviceFilter, errorsOnly, searchQuery]);

  const loadAlerts = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      qs.set('page', String(alertPage));
      qs.set('pageSize', '10');
      if (serviceFilter !== 'ALL') qs.set('service', serviceFilter);
      if (alertStatusFilter !== 'ALL') qs.set('status', alertStatusFilter);

      const res = await fetch(`/api/alerts?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) setAlertsData((await res.json()) as AlertListResponse);
    } catch {
      // ignore
    }
  }, [alertPage, serviceFilter, alertStatusFilter]);

  const loadSpanDetail = useCallback(async (spanId: string) => {
    setActiveSpanId(spanId);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/spans/${encodeURIComponent(spanId)}`, { cache: 'no-store' });
      if (res.ok) setSpanDetail((await res.json()) as SpanDetailResponse);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadSpans();
  }, [loadSpans]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  const updateAlertStatus = async (alertId: string, nextStatus: AlertStatus) => {
    const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (res.ok) {
      setActionBanner(`告警 ${alertId} 状态已更新为 ${nextStatus}，已同步刷新聚合指标。`);
      await Promise.all([loadAlerts(), loadOverview(), loadHealth()]);
    }
  };

  const ingestDemoErrorSpan = async () => {
    const targetService = serviceFilter !== 'ALL' ? serviceFilter : 'payment-router';
    const res = await fetch('/api/spans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceName: targetService,
        route: '/v1/payments/charge',
        httpMethod: 'POST',
        statusCode: 503,
        durationMs: 1280,
        tags: ['critical', 'live-injected'],
      }),
    });
    if (res.ok) {
      const created = await res.json();
      setActionBanner(`已写入新异常 Span ${created.spanId} (${targetService} · 503 · 1280ms)，聚合缓存已刷新。`);
      setSpanPage(1);
      await Promise.all([loadSpans(), loadOverview(), loadHealth()]);
    }
  };

  return (
    <main className="tb-shell">
      <header className="tb-header">
        <div>
          <h1>TraceBoard 接口追踪与告警分析看板</h1>
          <p>12,000+ 分布式追踪 Span · SQLite 索引与载荷优化 · 聚合缓存失效 · 搜索竞态防护</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} data-testid="health-bar">
          <span className={health?.database.ok ? 'tb-pill tb-pill-ok' : 'tb-pill tb-pill-danger'}>
            SQLite: {health?.database.ok ? 'UP' : 'CHECKING'}
          </span>
          <span className="tb-pill tb-pill-info" data-testid="health-span-count">
            Spans: {health?.database.totalSpans ?? '—'}
          </span>
          <span className="tb-pill tb-pill-info">
            Cache: {overview?.cacheMeta.hit ? 'HIT' : 'MISS'}
          </span>
        </div>
      </header>

      {actionBanner && (
        <div className="tb-banner" data-testid="action-banner">
          {actionBanner}
        </div>
      )}

      <section className="tb-kpi-grid" data-testid="kpi-grid">
        <div className="tb-kpi-card">
          <div className="tb-kpi-label">总 Span 数</div>
          <div className="tb-kpi-value" data-testid="kpi-total-spans">
            {overview?.totals.totalSpans ?? '—'}
          </div>
          <div className="tb-kpi-sub">筛选：{serviceFilter}</div>
        </div>
        <div className="tb-kpi-card">
          <div className="tb-kpi-label">错误率 / 错误数</div>
          <div className="tb-kpi-value" data-testid="kpi-error-rate">
            {overview ? `${overview.totals.errorRate.toFixed(2)}%` : '—'}
          </div>
          <div className="tb-kpi-sub" data-testid="kpi-error-spans">
            错误 Span：{overview?.totals.errorSpans ?? '—'}
          </div>
        </div>
        <div className="tb-kpi-card">
          <div className="tb-kpi-label">P95 延迟</div>
          <div className="tb-kpi-value" data-testid="kpi-p95">
            {overview ? `${overview.totals.p95DurationMs} ms` : '—'}
          </div>
          <div className="tb-kpi-sub">平均：{overview ? `${overview.totals.avgDurationMs} ms` : '—'}</div>
        </div>
        <div className="tb-kpi-card">
          <div className="tb-kpi-label">未处理告警 (OPEN)</div>
          <div className="tb-kpi-value" data-testid="kpi-open-alerts">
            {overview?.totals.openAlerts ?? '—'}
          </div>
          <div className="tb-kpi-sub" data-testid="kpi-critical-alerts">
            严重 (CRITICAL)：{overview?.totals.criticalOpenAlerts ?? '—'}
          </div>
        </div>
      </section>

      <div className="tb-main-grid">
        <section className="tb-card">
          <div className="tb-card-header">
            <h2>接口追踪 Span 列表</h2>
            <button
              type="button"
              className="tb-btn tb-btn-primary"
              data-testid="ingest-error-span-btn"
              onClick={() => void ingestDemoErrorSpan()}
            >
              模拟写入异常 Span
            </button>
          </div>

          <div className="tb-toolbar">
            <select
              className="tb-select"
              data-testid="service-filter"
              value={serviceFilter}
              onChange={(e) => {
                setServiceFilter(e.target.value);
                setSpanPage(1);
                setAlertPage(1);
              }}
            >
              <option value="ALL">全部服务</option>
              <option value="api-gateway">api-gateway</option>
              <option value="order-engine">order-engine</option>
              <option value="payment-router">payment-router</option>
              <option value="inventory-sync">inventory-sync</option>
              <option value="notify-worker">notify-worker</option>
              <option value="search-index">search-index</option>
            </select>

            <input
              type="text"
              className="tb-input"
              data-testid="span-search-input"
              placeholder="搜索路由 / Span ID / Trace ID..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSpanPage(1);
              }}
            />

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input
                type="checkbox"
                data-testid="errors-only-toggle"
                checked={errorsOnly}
                onChange={(e) => {
                  setErrorsOnly(e.target.checked);
                  setSpanPage(1);
                }}
              />
              仅看错误 (5xx)
            </label>
          </div>

          <div className="tb-table-wrap">
            <table className="tb-table" data-testid="spans-table">
              <thead>
                <tr>
                  <th>Span ID</th>
                  <th>服务</th>
                  <th>路由</th>
                  <th>状态码</th>
                  <th>耗时</th>
                  <th>告警数</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {spansData && spansData.items.length > 0 ? (
                  spansData.items.map((sp) => (
                    <tr
                      key={sp.spanId}
                      className={activeSpanId === sp.spanId ? 'tb-row-active' : ''}
                      data-testid={`span-row-${sp.spanId}`}
                    >
                      <td>
                        <code>{sp.spanId}</code>
                      </td>
                      <td>{sp.serviceName}</td>
                      <td>{sp.route}</td>
                      <td>
                        <span className={statusBadgeClass(sp.isError ? 'ERROR' : 'OK')}>
                          {sp.httpMethod} {sp.statusCode}
                        </span>
                      </td>
                      <td>{sp.durationMs} ms</td>
                      <td>{sp.alertCount}</td>
                      <td>
                        <button
                          type="button"
                          className="tb-btn"
                          data-testid={`inspect-span-${sp.spanId}`}
                          onClick={() => void loadSpanDetail(sp.spanId)}
                        >
                          查看详情
                        </button>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="tb-muted">
                      {spansData ? '暂无匹配的 Span 记录。' : '正在加载 Span 追踪数据...'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="tb-pagination" data-testid="spans-pagination">
            <span>
              共 {spansData?.pagination.total ?? 0} 条 · 第 {spansData?.pagination.page ?? spanPage} /{' '}
              {spansData?.pagination.totalPages ?? 1} 页
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="tb-btn"
                data-testid="spans-prev-btn"
                disabled={spanPage <= 1}
                onClick={() => setSpanPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </button>
              <button
                type="button"
                className="tb-btn"
                data-testid="spans-next-btn"
                disabled={!spansData || spanPage >= spansData.pagination.totalPages}
                onClick={() => setSpanPage((p) => p + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </section>

        <aside className="tb-card" data-testid="span-detail-panel">
          <div className="tb-card-header">
            <h2>Span 诊断详情（按需加载）</h2>
          </div>

          {!activeSpanId && (
            <p className="tb-muted">点击左侧任意 Span 的「查看详情」按需拉取完整诊断载荷与关联告警。</p>
          )}
          {detailLoading && <p className="tb-muted">正在加载诊断载荷...</p>}
          {spanDetail && !detailLoading && (
            <div>
              <p>
                <strong>{spanDetail.span.spanId}</strong> · {spanDetail.span.serviceName} ·{' '}
                <code>{spanDetail.span.route}</code> ({spanDetail.span.durationMs} ms)
              </p>
              <p className="tb-muted">
                Trace: {spanDetail.span.traceId} · Tags: {spanDetail.span.tags.join(', ')}
              </p>
              <pre className="tb-pre" data-testid="span-detail-blob">
                {JSON.stringify(spanDetail.span.attributes, null, 2)}
              </pre>
            </div>
          )}
        </aside>
      </div>

      <section className="tb-card" data-testid="alerts-panel">
        <div className="tb-card-header">
          <h2>告警分析与处置队列</h2>
          <select
            className="tb-select"
            data-testid="alert-status-filter"
            value={alertStatusFilter}
            onChange={(e) => {
              setAlertStatusFilter(e.target.value);
              setAlertPage(1);
            }}
          >
            <option value="ALL">全部状态</option>
            <option value="OPEN">OPEN</option>
            <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
            <option value="RESOLVED">RESOLVED</option>
          </select>
        </div>

        <div className="tb-table-wrap">
          <table className="tb-table" data-testid="alerts-table">
            <thead>
              <tr>
                <th>Alert ID</th>
                <th>严重级别</th>
                <th>服务 / 路由</th>
                <th>规则</th>
                <th>状态</th>
                <th>处置操作</th>
              </tr>
            </thead>
            <tbody>
              {alertsData && alertsData.items.length > 0 ? (
                alertsData.items.map((a) => (
                  <tr key={a.alertId} data-testid={`alert-row-${a.alertId}`}>
                    <td>
                      <code>{a.alertId}</code>
                    </td>
                    <td>
                      <span className={statusBadgeClass(a.severity)}>{a.severity}</span>
                    </td>
                    <td>
                      {a.serviceName} · <code>{a.route}</code>
                    </td>
                    <td>{a.ruleName}</td>
                    <td>
                      <span className={statusBadgeClass(a.status)}>{a.status}</span>
                    </td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      {a.status === 'OPEN' && (
                        <button
                          type="button"
                          className="tb-btn"
                          data-testid={`ack-alert-${a.alertId}`}
                          onClick={() => void updateAlertStatus(a.alertId, 'ACKNOWLEDGED')}
                        >
                          确认
                        </button>
                      )}
                      {a.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          className="tb-btn tb-btn-primary"
                          data-testid={`resolve-alert-${a.alertId}`}
                          onClick={() => void updateAlertStatus(a.alertId, 'RESOLVED')}
                        >
                          解决
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="tb-muted">
                    暂无符合条件的告警。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
