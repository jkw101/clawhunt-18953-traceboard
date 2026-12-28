import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');

const appPort = process.env.PORT || '3200';
const mode = process.argv.includes('--dev') ? 'dev' : 'start';
const dbPath = process.env.TRACEBOARD_DB_PATH || path.join(appDir, 'data', 'traceboard.sqlite');

let nextProc = null;
let shuttingDown = false;

async function waitForHealth(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        console.log(`[start-all] TraceBoard (${mode}) is ready at ${url}`);
        return;
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (nextProc && !nextProc.killed) {
    try {
      nextProc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  setTimeout(() => process.exit(code), 300).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function main() {
  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  nextProc = spawn(process.execPath, [nextBin, mode, '-p', appPort, '-H', '127.0.0.1'], {
    cwd: appDir,
    env: {
      ...process.env,
      PORT: appPort,
      TRACEBOARD_DB_PATH: dbPath,
    },
    stdio: 'inherit',
  });

  nextProc.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[start-all] Next.js (${mode}) exited unexpectedly with code ${code}`);
      shutdown(code || 1);
    }
  });

  await waitForHealth(`http://127.0.0.1:${appPort}/api/health`);
  console.log(`[start-all] TraceBoard ready (mode=${mode}, port=${appPort}, db=${path.basename(dbPath)})`);
}

main().catch((err) => {
  console.error('[start-all] startup failed:', err);
  shutdown(1);
});
