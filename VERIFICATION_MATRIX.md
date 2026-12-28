# TraceBoard Verification Matrix

Maps every functional, performance, interaction, and regression requirement in `TASK.md` (`REQ-01`–`REQ-07`) to its black-box contract/benchmark tests (`T-01`–`T-18` in `verifier/tests/contract.spec.ts`), headless browser CDP UI tests (`UI-01`–`UI-08` in `verifier/scripts/run-ui-e2e.mjs`), playtest rubric (`R-01`–`R-06` in `PLAYTEST_RUBRIC.md`), and anti-gaming mutants (`M1`–`M4` in `verifier/scripts/run-mutations.mjs`).

## 1. Requirement ↔ Black-Box Test ↔ UI E2E ↔ Anti-Gaming Mutant Mapping

| Requirement | Description | Black-Box Tests (`verifier/tests/contract.spec.ts`) | Browser UI E2E & Rubric | Anti-Gaming Mutants | Pass Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`REQ-01`** | 消除 `GET /api/spans` 与 `GET /api/alerts` N+1 查询并保证分页/汇总准确 | `T-04`, `T-05`, `T-08`, `T-09` | `UI-01`, `UI-02` / `R-01`, `R-02` | `M3` (`reintroduce_full_scan_no_cache`) | 分页无重叠、关联服务与告警计数准确、15 次查询 P95 达标 |
| **`REQ-02`** | 补充 SQLite 复合索引消除 12,000 行全表内存扫描 | `T-04`, `T-05`, `T-09`, `T-14` | `UI-03` / `R-03` | `M3` (`reintroduce_full_scan_no_cache`) | `/api/spans` P95 `< 45ms`、`/api/alerts` P95 `< 35ms`、搜索 `< 60ms` |
| **`REQ-03`** | 裁剪列表响应载荷，完整 `payloadBlob` 仅由详情按需返回 | `T-03`, `T-06`, `T-07` | `UI-02` / `R-02` | `M1` (`reintroduce_bloated_payload`) | 25 条列表 `< 12 KB`、50 条 `< 24 KB` 且不含 `payloadBlob`/`tagsJson`；详情返回完整诊断载荷 |
| **`REQ-04`** | 聚合缓存、写后即时失效与前端搜索竞态防护 | `T-10`, `T-11`, `T-12`, `T-13`, `T-17` | `UI-04`, `UI-05`, `UI-06` / `R-04`, `R-05` | `M2` (`disable_cache_invalidation`), `M3`, `M4` (`ignore_service_filter_in_overview`) | 冷查 `< 120ms`、热查 P95 `< 20ms`；告警更新与 Span 写入后零脏读；CDP 延迟注入下旧搜索不覆盖新搜索 |
| **`REQ-05`** | 输入校验、并发读写稳定与真进程重启 SQLite 持久化 | `T-08`, `T-11`, `T-12`, `T-13`, `T-15`, `T-16`, `T-17`, `T-18` | `UI-07` / `R-06` | `M2`, `M4` | 非法输入 `400`/未知资源 `404`、8 路并发 0 报错、真进程重启后写入 Span 与已解决告警持久化不丢失 |
| **`REQ-06`** | 页面实时联动、按需抽屉与零报错体验 | `T-02` | `UI-01`–`UI-08` / `R-01`–`R-06` | `M1`, `M2` | `/` SSR 200、`/favicon.ico` 200、`test:ui` 8/8 PASS，0 控制台错误、0 HTTP `>= 400` |
| **`REQ-07`** | 既有功能回归保护（`/api/health` 与详情接口） | `T-01`, `T-02`, `T-03` | `UI-01`, `UI-08` / `R-01`, `R-06` | — | `/api/health` 返回 12,000 Spans / 6 Services，`/api/spans/SPAN-00001` 正常返回且 `404 < 200ms` |

## 2. Anti-Gaming Mutation Matrix (`M1`–`M4`)

| Mutant ID | Name | Injected Defect | Expected Catching Tests |
| :--- | :--- | :--- | :--- |
| **`M1`** | `reintroduce_bloated_payload` | Re-embeds ~1.2 KB `payload_blob` into `GET /api/spans` list items | `T-06`, `T-07` |
| **`M2`** | `disable_cache_invalidation` | Disables `overviewCache.clear()` on write mutations | `T-12`, `T-13`, `T-16`, `T-17` |
| **`M3`** | `reintroduce_full_scan_no_cache` | Bypasses overview cache and runs uncached full-blob SQLite scans | `T-10` |
| **`M4`** | `ignore_service_filter_in_overview` | Ignores `service` filter parameter in `GET /api/metrics/overview` | `T-11`, `T-13` |
