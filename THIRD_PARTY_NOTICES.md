# Third-Party Notices & Provenance Statement

## 1. Authorship & Data Provenance

- **Source Code & Task Design**: 100% originally authored for the **TraceBoard** Next.js 15 full-stack performance optimization benchmark (`starter/`, `solution/`, `verifier/`, and documentation).
- **Synthetic Telemetry Dataset**: All 6 microservices (`api-gateway`, `order-engine`, `payment-router`, `inventory-sync`, `notify-worker`, `search-index`), 12,000 distributed trace spans, diagnostic attributes, and ~360 alert events are deterministically generated at runtime by an original PRNG seed (`seed = 18953`) in `src/lib/seed.ts`.
- **Zero Restricted Content**: This repository contains zero real production logs/traces, zero customer PII, zero credentials/API keys/secrets, and zero third-party copyrighted media or external CDN assets.
- **AI Training & Evaluation Authorization**: All original code, deterministic seed generators, verification suites, and documentation are released under the **MIT License** (`LICENSE`), explicitly permitting AI model training, evaluation, modification, and redistribution.

## 2. Open-Source Runtime & Dev Dependencies

All external packages are installed from the public npm registry via pinned lockfiles (`starter/package-lock.json`, `solution/package-lock.json`, `verifier/package-lock.json`):

| Package | Pinned Version | Usage Scope | License |
| :--- | :--- | :--- | :--- |
| `next` | `15.5.31` | Next.js 15 App Router full-stack framework (`starter/`, `solution/`) | MIT |
| `react` | `19.2.9` | UI runtime (`starter/`, `solution/`) | MIT |
| `react-dom` | `19.2.9` | DOM renderer (`starter/`, `solution/`) | MIT |
| `typescript` | `5.8.3` | Static type checking (`starter/`, `solution/`, `verifier/`) | Apache-2.0 |
| `@types/node` | `22.15.3` | Node.js type definitions | MIT |
| `@types/react` | `19.1.2` | React type definitions | MIT |
| `@types/react-dom` | `19.1.2` | React DOM type definitions | MIT |
| `vitest` | `3.1.4` | Black-box correctness & benchmark test runner (`verifier/`) | MIT |

SQLite persistence uses Node.js built-in `node:sqlite` (`DatabaseSync`, Node.js >= 22.5 / tested on Node.js 24.x), requiring zero native C++ addon compilation and zero external database servers. Headless browser UI verification uses Node.js built-in `WebSocket` over Chrome DevTools Protocol (CDP) with zero extra npm dependencies.
