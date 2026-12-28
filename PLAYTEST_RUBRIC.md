# TraceBoard Agent / Engineer Playtest Rubric

Evaluates live browser interactivity, search race-condition safety, and cache-invalidation UI linkage of TraceBoard (`npm --prefix solution run start:all`), aligned with automated headless Chrome/Edge CDP script `verifier/scripts/run-ui-e2e.mjs` (`npm --prefix verifier run test:ui`).

**Passing Threshold**: `>= 90 / 100` with `0` blocking defects, `0` console errors, and `0` failed HTTP requests (`>= 400`, including `/favicon.ico`).

| Rubric ID | Dimension | Weight | Verification Steps & Observable Pass Criteria | Automated Coverage |
| :--- | :--- | :--- | :--- | :--- |
| **`R-01`** | Health Telemetry & Initial 12k KPIs | 15 | Load `/`: health bar displays `SQLite: UP` and `Spans: 12000`; KPI total spans = `12000`; page 1 renders 25 slim span rows. | `UI-01` |
| **`R-02`** | Pagination & On-Demand Diagnostic Detail | 15 | Navigate page `1 -> 2 -> 1`; click「查看详情」on a span and confirm side panel loads full `breadcrumbs` diagnostic JSON on demand. | `UI-02` |
| **`R-03`** | Service Filter ↔ KPI Synchronization | 15 | Select `payment-router` in `[data-testid="service-filter"]`: KPI total spans drops from `12000` to service subset; reset to `ALL` restores `12000`. | `UI-03` |
| **`R-04`** | Frontend Search Race-Condition Safety | 20 | Type `payments` (delayed 600ms via CDP Fetch interception) then rapidly switch to `inventory` (fast): UI displays `inventory` rows and is NEVER overwritten when delayed `payments` arrives. | `UI-04` |
| **`R-05`** | Live Cache Invalidation on Alert & Span Writes | 20 | Click「解决」on an `OPEN` alert -> KPI `未处理告警` immediately decrements by 1; click「模拟写入异常 Span」-> KPI `总 Span 数` immediately increments `12000 -> 12001`. | `UI-05`, `UI-06` |
| **`R-06`** | Reload Durability & Zero Runtime Errors | 15 | Perform hard browser reload: persisted `12001` spans and decremented `openAlerts` remain intact from SQLite; console errors = `0`, failed HTTP requests (including `/favicon.ico`) = `0`. | `UI-07`, `UI-08` |
