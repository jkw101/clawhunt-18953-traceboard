import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const verifierDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(verifierDir, '..');

function findBrowserBinary() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function killProcess(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.killed || proc.exitCode !== null) return resolve();
    proc.once('exit', () => resolve());
    try {
      proc.kill('SIGTERM');
    } catch {
      return resolve();
    }
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      resolve();
    }, 2500).unref();
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method) || [];
          for (const h of handlers) h(msg.params);
        }
      });
    });
  }

  on(method, fn) {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Browser eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async waitFor(expression, label, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(expression);
      if (val) return val;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for UI condition: ${label}`);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function main() {
  const target = process.argv[2] || 'solution';
  const appDir = path.join(repoRoot, target);
  const browserBin = findBrowserBinary();
  if (!browserBin) {
    console.error('[ui-e2e] FAIL — No Chrome/Chromium/Edge binary found. Set CHROME_PATH env var.');
    process.exit(1);
  }
  if (!fs.existsSync(path.join(appDir, '.next', 'BUILD_ID'))) {
    console.error(`[ui-e2e] FAIL — Missing production build in ${appDir}. Run "npm --prefix ${target} run build" first.`);
    process.exit(1);
  }

  const appPort = await getFreePort();
  const cdpPort = await getFreePort();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceboard-ui-e2e-'));
  const dbPath = path.join(tempDir, 'ui-e2e.sqlite');
  const profileDir = path.join(tempDir, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');

  let appProc = null;
  let chromeProc = null;
  let cdp = null;

  const consoleErrors = [];
  const failedRequests = [];
  let totalRequests = 0;
  const checks = [];

  function record(id, name, passed, detail) {
    checks.push({ id, name, passed, detail });
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id} (${name}) — ${detail}`);
    if (!passed) throw new Error(`${id} failed: ${detail}`);
  }

  try {
    appProc = spawn(process.execPath, [nextBin, 'start', '-p', String(appPort), '-H', '127.0.0.1'], {
      cwd: appDir,
      env: {
        ...process.env,
        PORT: String(appPort),
        TRACEBOARD_DB_PATH: dbPath,
        NODE_ENV: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForHttp(`http://127.0.0.1:${appPort}/api/health`, 30000);

    chromeProc = spawn(
      browserBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${profileDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, 15000);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not acquire CDP page target websocket URL');
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Log.enable');

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      consoleErrors.push(p.exceptionDetails?.text || 'uncaught exception');
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') {
        consoleErrors.push(p.entry.text || 'browser log error');
      }
    });
    cdp.on('Network.responseReceived', (p) => {
      totalRequests += 1;
      if (p.response?.status >= 400) {
        failedRequests.push({ url: p.response.url, status: p.response.status });
      }
    });

    const appUrl = `http://127.0.0.1:${appPort}/`;
    await cdp.send('Page.navigate', { url: appUrl });

    // UI-01: Health bar, 12,000 KPI & 25 rows on Page 1
    await cdp.waitFor(
      `document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim() === '12000' && document.querySelectorAll('[data-testid^="span-row-"]').length === 25`,
      'Initial 12000 KPI & 25 span rows'
    );
    const healthTxt = await cdp.eval(`document.querySelector('[data-testid="health-bar"]')?.textContent?.trim()`);
    record('UI-01', 'health_kpis_page1', healthTxt.includes('SQLite: UP') && healthTxt.includes('12000'), `health="${healthTxt}"`);

    // UI-02: Pagination & on-demand Span diagnostic detail drawer
    await cdp.eval(`document.querySelector('[data-testid="spans-next-btn"]').click()`);
    await cdp.waitFor(
      `document.querySelector('[data-testid="spans-pagination"]')?.textContent?.includes('第 2 / 480 页')`,
      'Page 2 pagination'
    );
    await cdp.eval(`document.querySelector('[data-testid="spans-prev-btn"]').click()`);
    await cdp.waitFor(
      `document.querySelector('[data-testid="spans-pagination"]')?.textContent?.includes('第 1 / 480 页')`,
      'Back to Page 1'
    );
    await cdp.eval(`document.querySelector('[data-testid^="inspect-span-"]').click()`);
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="span-detail-blob"]')?.textContent?.includes('breadcrumbs'))`,
      'On-demand span detail diagnostics loaded'
    );
    record('UI-02', 'pagination_and_ondemand_detail', true, 'Verified Page 1<->2 and on-demand payloadBlob detail');

    // UI-03: Service filter aligns KPI totalSpans & table rows
    await cdp.eval(`(() => {
      const sel = document.querySelector('[data-testid="service-filter"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'payment-router');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `Number(document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim()) > 0 && Number(document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim()) < 12000`,
      'Filtered service KPI updated'
    );
    const paySpanCount = await cdp.eval(`document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim()`);
    await cdp.eval(`(() => {
      const sel = document.querySelector('[data-testid="service-filter"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'ALL');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim() === '12000'`,
      'Reset ALL service filter'
    );
    record('UI-03', 'service_filter_kpi_sync', true, `payment-router spans=${paySpanCount} -> reset=12000`);

    // UI-04: Real frontend search race-condition verification via CDP Fetch delay!
    // Delay q=payments response by 600ms while releasing q=inventory immediately.
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api/spans*' }] });
    cdp.on('Fetch.requestPaused', async (p) => {
      try {
        if (p.request.url.includes('q=payments')) {
          await new Promise((r) => setTimeout(r, 600));
        }
        await cdp.send('Fetch.continueRequest', { requestId: p.requestId });
      } catch {
        // request may already be aborted by AbortController — expected!
      }
    });

    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="span-search-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'payments');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 60));
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="span-search-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'inventory');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    await cdp.waitFor(
      `document.querySelectorAll('[data-testid^="span-row-"]').length > 0 && Array.from(document.querySelectorAll('[data-testid^="span-row-"]')).every(r => r.textContent.includes('inventory'))`,
      'Inventory search results rendered'
    );
    // Wait past the 600ms delayed payments response to prove stale response does NOT overwrite inventory!
    await new Promise((r) => setTimeout(r, 850));
    const stillInventory = await cdp.eval(
      `document.querySelectorAll('[data-testid^="span-row-"]').length > 0 && Array.from(document.querySelectorAll('[data-testid^="span-row-"]')).every(r => r.textContent.includes('inventory'))`
    );
    await cdp.send('Fetch.disable');

    // Clear search
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-testid="span-search-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `document.querySelector('[data-testid="spans-pagination"]')?.textContent?.includes('共 12000 条')`,
      'Cleared search back to 12000'
    );
    record('UI-04', 'search_race_condition_guard', stillInventory === true, 'Delayed q=payments did not overwrite newer q=inventory results');

    // UI-05: Resolve an OPEN alert -> live overview KPI openAlerts decrements immediately (cache invalidation)
    const openBefore = Number(await cdp.eval(`document.querySelector('[data-testid="kpi-open-alerts"]')?.textContent?.trim()`));
    await cdp.eval(`document.querySelector('[data-testid^="resolve-alert-"]').click()`);
    await cdp.waitFor(
      `Number(document.querySelector('[data-testid="kpi-open-alerts"]')?.textContent?.trim()) === ${openBefore - 1}`,
      'KPI openAlerts decremented by 1'
    );
    record('UI-05', 'alert_resolve_cache_invalidation', true, `openAlerts ${openBefore} -> ${openBefore - 1}`);

    // UI-06: Ingest live error span -> KPI totalSpans increments 12000 -> 12001 immediately
    await cdp.eval(`document.querySelector('[data-testid="ingest-error-span-btn"]').click()`);
    await cdp.waitFor(
      `document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim() === '12001'`,
      'KPI totalSpans incremented to 12001'
    );
    record('UI-06', 'span_ingest_cache_invalidation', true, 'totalSpans 12000 -> 12001 immediately in UI');

    // UI-07: Full page reload SQLite persistence
    await cdp.send('Page.reload', { ignoreCache: true });
    await cdp.waitFor(
      `document.querySelector('[data-testid="kpi-total-spans"]')?.textContent?.trim() === '12001' && Number(document.querySelector('[data-testid="kpi-open-alerts"]')?.textContent?.trim()) === ${openBefore - 1}`,
      'Reload preserved 12001 spans and resolved alert count'
    );
    record('UI-07', 'reload_sqlite_persistence', true, `Reload preserved spans=12001, openAlerts=${openBefore - 1}`);

    // UI-08: Zero console errors & zero HTTP >=400 (including /favicon.ico)
    const favStatus = (await fetch(`http://127.0.0.1:${appPort}/favicon.ico`)).status;
    record(
      'UI-08',
      'zero_console_and_http_errors',
      consoleErrors.length === 0 && failedRequests.length === 0 && favStatus === 200,
      `consoleErrors=${consoleErrors.length}, failedRequests=${failedRequests.length}, favicon=${favStatus}, totalRequests=${totalRequests}`
    );

    const report = {
      target,
      total: checks.length,
      passed: checks.filter((c) => c.passed).length,
      failed: checks.filter((c) => !c.passed).length,
      console_errors: consoleErrors.length,
      failed_http_requests: failedRequests.length,
      total_http_requests: totalRequests,
      favicon_status: favStatus,
      checks,
      generated_at: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(verifierDir, 'ui-e2e-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`[ui-e2e:${target}] Summary: ${report.passed}/${report.total} PASS (0 console errors, 0 failed HTTP). Wrote verifier/ui-e2e-report.json`);
  } finally {
    if (cdp) cdp.close();
    await killProcess(chromeProc);
    await killProcess(appProc);
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
}

main().catch((err) => {
  console.error('[ui-e2e] Fatal error:', err);
  process.exit(1);
});
