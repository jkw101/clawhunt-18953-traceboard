import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const verifierDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(verifierDir, '..');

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

function runCommand(cmd, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('exit', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function runVerifierForApp({ targetName, appDir, writeReport = false, quiet = false }) {
  const appPort = await getFreePort();
  const controlPort = await getFreePort();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `traceboard-${targetName}-`));
  const dbPath = path.join(tempDir, 'traceboard.sqlite');
  const vitestJsonPath = path.join(tempDir, 'vitest-result.json');

  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!fs.existsSync(path.join(appDir, '.next', 'BUILD_ID'))) {
    throw new Error(`Missing production build in ${appDir}. Run "npm run build" first.`);
  }

  let appProc = null;
  let controlServer = null;

  const startApp = async () => {
    const proc = spawn(process.execPath, [nextBin, 'start', '-p', String(appPort), '-H', '127.0.0.1'], {
      cwd: appDir,
      env: {
        ...process.env,
        PORT: String(appPort),
        TRACEBOARD_DB_PATH: dbPath,
        NODE_ENV: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    appProc = proc;
    await waitForHttp(`http://127.0.0.1:${appPort}/api/health`, 30000);
  };

  try {
    await startApp();

    controlServer = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/restart-app') {
        try {
          await killProcess(appProc);
          await startApp();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ restarted: true }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => controlServer.listen(controlPort, '127.0.0.1', resolve));

    const vitestBin = path.join(verifierDir, 'node_modules', 'vitest', 'vitest.mjs');
    const result = await runCommand(
      process.execPath,
      [vitestBin, 'run', '--reporter=default', '--reporter=json', `--outputFile=${vitestJsonPath}`],
      verifierDir,
      {
        ...process.env,
        TRACEBOARD_APP_URL: `http://127.0.0.1:${appPort}`,
        VERIFIER_CONTROL_URL: `http://127.0.0.1:${controlPort}`,
      }
    );

    if (!quiet) {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }

    let parsed = null;
    if (fs.existsSync(vitestJsonPath)) {
      parsed = JSON.parse(fs.readFileSync(vitestJsonPath, 'utf8'));
    }

    const assertions = parsed?.testResults?.[0]?.assertionResults || [];
    const passedTests = assertions.filter((a) => a.status === 'passed').map((a) => a.title);
    const failedTests = assertions.filter((a) => a.status !== 'passed').map((a) => a.title);

    const summary = {
      target: targetName,
      total: assertions.length,
      passed: passedTests.length,
      failed: failedTests.length,
      smoke_total: 3,
      smoke_passed: passedTests.filter((t) => /^T-0[123]\b/.test(t)).length,
      perf_and_contract_total: Math.max(0, assertions.length - 3),
      perf_and_contract_passed: passedTests.filter((t) => !/^T-0[123]\b/.test(t)).length,
      failed_ids: failedTests.map((t) => (t.match(/^(T-\d+)/) ? t.match(/^(T-\d+)/)[1] : t)),
      exit_code: result.code,
      generated_at: new Date().toISOString(),
    };

    if (writeReport) {
      fs.writeFileSync(path.join(verifierDir, 'report.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
    }

    if (!quiet) {
      console.log(
        `[verifier:${targetName}] Smoke: ${summary.smoke_passed}/${summary.smoke_total} PASS | Perf/Contract: ${summary.perf_and_contract_passed}/${summary.perf_and_contract_total} PASS | Total: ${summary.passed}/${summary.total} PASS`
      );
      if (writeReport) {
        console.log(`[verifier:${targetName}] Wrote verifier/report.json`);
      }
    }

    return summary;
  } finally {
    if (controlServer) {
      await new Promise((resolve) => controlServer.close(() => resolve()));
    }
    await killProcess(appProc);
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = process.argv[2] || 'solution';
  const appDir = path.join(repoRoot, target);
  if (!fs.existsSync(appDir)) {
    console.error(`[verifier] Target directory not found: ${appDir}`);
    process.exit(1);
  }
  runVerifierForApp({
    targetName: target,
    appDir,
    writeReport: target === 'solution',
    quiet: false,
  })
    .then((summary) => {
      process.exit(summary.exit_code);
    })
    .catch((err) => {
      console.error('[verifier] Fatal error:', err);
      process.exit(1);
    });
}
