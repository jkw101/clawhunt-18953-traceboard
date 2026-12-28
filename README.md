# TraceBoard 接口追踪与告警分析看板 — Next.js 15 全栈性能优化基准题

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**TraceBoard** 是一道完整的真实工程场景 **Next.js 15 App Router + TypeScript + SQLite** 全栈性能优化基准题：基于 12,000 条确定性合成分布式 Span 与告警数据，系统性地覆盖 **N+1 查询消除、复合与覆盖索引、列表载荷精简、聚合缓存与写后即时失效、前端搜索防竞态**，并配备独立黑盒契约与性能基准套件、无头浏览器 CDP 自动化交互脚本（含真实网络延迟注入测试）、Agent 试玩 Rubric 与 4 项防规避负向变异验证。

---

## 1. 仓库结构

| 路径 | 说明 |
| :--- | :--- |
| `TASK.md` | 完整候选人任务规格（`REQ-01`–`REQ-07`、接口契约、精确 P95 延迟与载荷预算） |
| `PLAYTEST_RUBRIC.md` | 浏览器端与 Agent 试玩评分细则（`R-01`–`R-06`，100 分制，对应 `UI-01`–`UI-08`） |
| `starter/` | 初始工作区（可独立编译启动，自动生成 12,000 条 Span，含 4 类真实全栈性能瓶颈） |
| `solution/` | 参考优化实现（修复 `REQ-01`–`REQ-07`，18/18 黑盒契约与性能测试 + 8/8 浏览器 CDP 测试全通过） |
| `patch.diff` | 从 `starter/` 到 `solution/` 的标准 Git 补丁（`git apply --check patch.diff` 零报错） |
| `verifier/` | 独立黑盒验证套件（Vitest 18 项 + 无头浏览器 CDP UI E2E 8 项 + 4 项防规避变异 + 合规巡检） |
| `VERIFICATION_MATRIX.md` | `REQ-01`–`REQ-07` ↔ `T-01`–`T-18` ↔ `UI-01`–`UI-08` ↔ `R-01`–`R-06` ↔ `M1`–`M4` 映射矩阵 |
| `DESIGN_CHANGELOG.md` / `AI_TRAJECTORY.md` | 多轮架构与性能剖析演进摘要 |
| `LICENSE` / `THIRD_PARTY_NOTICES.md` | MIT 许可证（明确覆盖 AI 训练、评测与改写加工）与 100% 原创及依赖授权声明 |

---

## 2. 运行环境要求

- **Node.js**：`>= 22.5.0`（使用内置 `node:sqlite` 与原生 `WebSocket`，零原生 C++ 编译依赖；实测于 `Node.js v24.21.0`）
- **npm**：`>= 10.0.0`（实测于 `npm 11.19.0`）
- **Git**：`>= 2.40`
- **浏览器（仅运行 `test:ui` 时需要）**：本机 Chrome / Chromium / Edge 任一即可（自动探测，支持 `CHROME_PATH` 覆盖，零额外 npm 依赖）
- **锁定核心依赖**：`next@15.5.31`、`react@19.2.9`、`react-dom@19.2.9`、`typescript@5.8.3`、`vitest@3.1.4`

---

## 3. 快速启动与全流程复现

### 3.1 安装依赖与构建

```bash
npm --prefix starter ci && npm --prefix starter run build
npm --prefix solution ci && npm --prefix solution run build
npm --prefix verifier ci && npm --prefix verifier run typecheck
```

### 3.2 一键启动本地服务（自动初始化 12,000 条 Span SQLite 库）

```bash
# 默认端口 3200，支持 PORT / TRACEBOARD_DB_PATH 环境变量覆盖
npm --prefix solution run start:all

# 或开发模式
node solution/scripts/start-all.mjs --dev
```

### 3.3 运行独立黑盒验收、CDP 浏览器交互、变异体防规避与合规巡检

```bash
# 1. 验证 patch.diff 可干净应用于 starter/
git apply --check patch.diff

# 2. 验证 starter/（冒烟/回归通过，性能/载荷/缓存瓶颈被稳定拦截，退出码 1）
npm --prefix verifier run test:starter

# 3. 验证 solution/（18/18 黑盒契约、延迟预算、载荷上限、缓存失效、并发与真重启持久化全通过，退出码 0）
npm --prefix verifier run test:solution

# 4. 运行无头浏览器 CDP 自动化交互与搜索防竞态测试（8/8 PASS，0 控制台报错与 0 HTTP >= 400，退出码 0）
npm --prefix verifier run test:ui

# 5. 运行 4 项防规避负向变异验证（4/4 全部被拦截，退出码 0）
npm --prefix verifier run test:mutations

# 6. 运行仓库结构、矩阵同步、零密钥/零本机路径合规巡检（退出码 0）
npm --prefix verifier run check:hygiene
```

---

## 4. 公平性与黑盒设计说明

- `verifier/tests/contract.spec.ts` 不导入 `starter/src` 或 `solution/src` 的任何内部代码，也不检查内部索引名或缓存变量名，仅通过公开 HTTP 响应正确性、真实 P95 耗时、响应字节体积、写后即时读取一致性、并发压测及强制进程重启持久化（`T-18`）进行验收。
- `verifier/scripts/run-ui-e2e.mjs` 通过标准 CDP `Fetch` 延迟注入验证前端搜索防竞态，不论实现采用 `AbortController`、请求序列号抑或防抖取消策略均能公平通过。

---

## 5. 来源与授权

本仓库全部源码、确定性 12,000 条合成脱敏 Span/告警种子脚本与验收套件均为 100% 原创，不含任何真实生产数据、个人隐私或密钥凭证，按 [LICENSE](LICENSE)（MIT License）开源，明确授权用于 AI 模型训练、评测、修改与二次加工。第三方开源依赖清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
