# TASK: TraceBoard 接口追踪与告警分析看板（Next.js 15 全栈性能优化）

## 1. 背景与业务场景

**TraceBoard** 是一个面向微服务架构的分布式接口追踪与告警分析平台（Next.js 15 App Router + TypeScript + SQLite）。
系统在首次启动时由确定性种子脚本（`src/lib/seed.ts`，固定种子 `18953`）自动写入：
- **6 个微服务**：`api-gateway`、`order-engine`、`payment-router`、`inventory-sync`、`notify-worker`、`search-index`；
- **12,000 条分布式追踪 Span**（每条附带约 1.2 KB 的诊断载荷 `payload_blob` 及标签 `tags_json`）；
- **约 360+ 条告警事件**（级别 `INFO`/`WARN`/`CRITICAL`，状态 `OPEN`/`ACKNOWLEDGED`/`RESOLVED`）。

当前 `starter/` 工作区已可完整启动并具备基础查询、详情查看、告警处置、健康检查与页面看板，但在 12,000 条 Span 规模下存在 4 类典型的全栈性能瓶颈：
1. **N+1 查询**（列表与告警查询逐行反查关联表）；
2. **缺失复合与覆盖索引**（全表扫描加载 12,000 行大字段进内存排序筛选）；
3. **列表响应载荷过载**（`GET /api/spans` 随列表返回全部 `payloadBlob` 与 `tagsJson`）；
4. **聚合指标无缓存与前端搜索竞态**（`GET /api/metrics/overview` 每次全表扫描且前端快速搜索无 `AbortController` / 序列号防乱序保护）。

你的任务是在**保留全部既有正确功能（健康检查、按需详情、过滤筛选、告警流转、写入持久化）**的前提下，完成以下 7 项需求（`REQ-01`–`REQ-07`）。

---

## 2. 功能与性能优化要求（`REQ-01`–`REQ-07`）

### `REQ-01` 消除列表与告警接口 N+1 查询
- `GET /api/spans` 与 `GET /api/alerts` 不得在应用层循环中逐条查询 `services` / `alerts` / `spans`，必须通过 SQL `JOIN` / 索引子查询与单次 SQL 聚合完成。
- 响应分页与过滤结果保持精确：`GET /api/spans` 返回 `{ items, pagination: { page, pageSize, total, totalPages } }`（各页不重叠，默认按最新时间倒序，亦允许确定性分页顺序）；`GET /api/alerts` 返回 `{ items, pagination, summary }`，其中 `summary` 必须与当前生效筛选条件（`service`、`status`、`severity`）严格一致。

### `REQ-02` 补充复合索引并消除全表内存扫描
- 为 `spans` 与 `alerts` 高频过滤与排序维度（`started_at`、`service_id + is_error + started_at`、`duration_ms`、`alerts(span_id)`、`alerts(status, severity, created_at)` 等）建立合理 SQLite 索引，并将过滤、排序、分页（`LIMIT/OFFSET`）下推至 SQLite。
- 性能基线（12,000 条 Span 下）：
  - `GET /api/spans` 连续 15 次多条件筛选/翻页查询 **P95 `< 45ms`**；
  - `GET /api/alerts` 连续 15 次筛选查询 **P95 `< 35ms`**；
  - `GET /api/spans?q=...` 路由/关键词检索 **`< 60ms`**。

### `REQ-03` 裁剪列表响应载荷，诊断明细按需加载
- `GET /api/spans` 列表接口必须只投影轻量字段（`spanId`, `traceId`, `serviceId`, `serviceName`, `route`, `httpMethod`, `statusCode`, `durationMs`, `isError`, `startedAt`, `alertCount`），**严禁在列表响应中返回 `payloadBlob` 或 `tagsJson`**。
- 载荷基线：`pageSize=25` 的 UTF-8 JSON 响应体积必须 **`< 12,000` 字节（`< 12 KB`）**；`pageSize=50` 必须 **`< 24,000` 字节（`< 24 KB`）**；`pageSize` 超过 100 时自动截断至 `<= 100`。
- 完整诊断 `payloadBlob`、解析后的 `attributes`、`tags` 与关联 `alerts` 仅在 `GET /api/spans/[spanId]` 按需返回（不存在的 `spanId` 返回 `404` 且耗时 `< 200ms`）。

### `REQ-04` 聚合指标缓存、写操作即时失效与前端搜索竞态防护
- `GET /api/metrics/overview`（支持 `service` 与 `windowHours` 筛选）：
  - 基于 SQL 聚合与轻量索引计算总 Span 数、错误数、错误率、平均耗时、P95 耗时、未处理告警数（`openAlerts`）、严重未处理告警数（`criticalOpenAlerts`）及各服务明细 `services[]`；筛选参数必须同时作用于 `totals` 与 `services`（未知服务返回 `totalSpans: 0, services: []`）。
  - 性能基线：冷查询 **`< 120ms`**；连续 10 次热查询 **P95 `< 20ms`**。
  - **写后即时失效（零脏读）**：当 `PATCH /api/alerts/[alertId]` 修改告警状态或 `POST /api/spans` 写入新 Span 后，必须立即失效受影响的聚合缓存，下一次 `GET /api/metrics/overview`（全局与按服务筛选）必须立刻反映最新计数。
- **前端搜索竞态防护**：首页 Span 搜索框（`[data-testid="span-search-input"]`）连续快速输入时，必须通过 `AbortController` 与单调请求序列号防止先发后至的旧搜索响应覆盖新搜索结果。

### `REQ-05` 数据校验、告警流转与 SQLite 持久化
- `PATCH /api/alerts/[alertId]`：支持 `OPEN` / `ACKNOWLEDGED` / `RESOLVED` 流转，非法状态返回 `400`，不存在的 `alertId` 返回 `404`。
- `POST /api/spans`：校验 `serviceName`、`route`、合法 `statusCode`（100–599）与非负整数 `durationMs`（非法返回 `400`，未知服务返回 `404`），成功返回 `201`。
- 并发混合读写（8 路并发查询 + 写入）不得出现 `SQLITE_BUSY` 5xx 报错。
- 所有新增 Span 与告警状态变更必须真实持久化至 `TRACEBOARD_DB_PATH` 指定的 SQLite 文件，应用进程重启后结果仍保持一致。

### `REQ-06` 前后端页面实时联动与零报错体验
- 首页（`/`）SSR 与客户端渲染无错误，`/favicon.ico` 返回 `200`。
- 页面支持健康栏、4 张 KPI 卡片、服务筛选联动 KPI、Span 翻页与按需详情抽屉、搜索防竞态、告警处置按钮联动 KPI 刷新、模拟写入异常 Span 联动刷新以及整页硬刷新持久化。

### `REQ-07` 回归保护
- 保留 `GET /api/health`（返回 `status: "ok"`、`database.ok: true`、`totalSpans: 12000`、`totalServices: 6`、`totalAlerts > 300`）。
- 保留 `GET /api/spans/[spanId]` 完整诊断载荷返回能力。

---

## 3. 验收方式说明

独立黑盒验收套件位于 `verifier/`，完全通过公开 HTTP 接口、实测 P95 延迟与响应字节数、并发压测、强制 Next.js 进程重启持久化（`VERIFIER_CONTROL_URL`）及无头浏览器 CDP 交互脚本（含真实网络延迟注入验证搜索防竞态）执行验收，不耦合任何内部私有函数或特定索引命名。任何满足上述契约与性能基线的正确实现均可通过全部 18 项契约/基准测试（`T-01`–`T-18`）与 8 项浏览器 UI E2E 测试（`UI-01`–`UI-08`）。
