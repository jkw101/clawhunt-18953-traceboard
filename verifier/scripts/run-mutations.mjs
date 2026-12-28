import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVerifierForApp } from './run-verifier.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const verifierDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(verifierDir, '..');
const solutionDir = path.join(repoRoot, 'solution');

const MUTANTS = [
  {
    id: 'M1',
    name: 'reintroduce_bloated_payload',
    description: 'Re-embeds heavy payload_blob (~1.2KB/row) into GET /api/spans list projection',
    file: 'src/app/api/spans/route.ts',
    apply(content) {
      const t1 = 's.status_code, s.duration_ms, s.is_error, s.started_at,';
      const t2 = 'alertCount: Number(row.alert_count || 0),';
      if (!content.includes(t1) || !content.includes(t2)) {
        throw new Error('M1 mutation target not found in spans route');
      }
      return content
        .replace(t1, 's.status_code, s.duration_ms, s.is_error, s.started_at, s.payload_blob,')
        .replace(t2, 'alertCount: Number(row.alert_count || 0), payloadBlob: String(row.payload_blob),');
    },
  },
  {
    id: 'M2',
    name: 'disable_cache_invalidation',
    description: 'Turns invalidateOverviewCache() into a no-op so alert/span mutations leave stale cached KPIs',
    file: 'src/lib/cache.ts',
    apply(content) {
      const target = 'overviewCache.clear();';
      if (!content.includes(target)) {
        throw new Error('M2 mutation target not found in cache.ts');
      }
      return content.replace(target, '// MUTANT M2: skipped cache invalidation');
    },
  },
  {
    id: 'M3',
    name: 'reintroduce_full_scan_no_cache',
    description: 'Removes indexes & replaces GET /api/metrics/overview with uncached full-table SELECT * scans',
    file: 'src/app/api/metrics/overview/route.ts',
    apply(content) {
      const target = 'const cached = getCachedOverview<OverviewMetricsResponse>(cacheKey);';
      if (!content.includes(target)) {
        throw new Error('M3 mutation target not found in overview route');
      }
      // Inject uncached full-blob scan inside overview handler so warm P95 breaches <20ms budget
      const replacement = `const cached = getCachedOverview<OverviewMetricsResponse>('__MUTANT_MISS__');
    for (let _m = 0; _m < 2; _m += 1) {
      getDb().prepare('SELECT payload_blob FROM spans').all();
    }`;
      return content.replace(target, replacement);
    },
  },
  {
    id: 'M4',
    name: 'ignore_service_filter_in_overview',
    description: 'Ignores service query parameter in GET /api/metrics/overview returning unfiltered global totals',
    file: 'src/app/api/metrics/overview/route.ts',
    apply(content) {
      const target = "const normalizedService = serviceFilter && serviceFilter !== 'ALL' ? serviceFilter : null;";
      if (!content.includes(target)) {
        throw new Error('M4 mutation target not found in overview route');
      }
      return content.replace(target, 'const normalizedService: string | null = null;');
    },
  },
];

function copyDirRecursive(src, dest, skipNames = new Set()) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, new Set());
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function buildNextApp(appDir) {
  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, 'build'], {
      cwd: appDir,
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Mutant next build failed (code ${code}): ${stderr.slice(-500)}`));
    });
  });
}

async function main() {
  console.log('=== TraceBoard Anti-Gaming Negative Mutation Suite (4 Mutants) ===');
  const results = [];
  const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceboard-mutants-'));

  try {
    copyDirRecursive(solutionDir, tmpAppDir, new Set(['.next', 'data']));

    for (const mutant of MUTANTS) {
      const targetFile = path.join(tmpAppDir, mutant.file);
      const original = fs.readFileSync(targetFile, 'utf8');
      try {
        const mutated = mutant.apply(original);
        fs.writeFileSync(targetFile, mutated, 'utf8');

        await buildNextApp(tmpAppDir);

        const summary = await runVerifierForApp({
          targetName: `mutant-${mutant.id}`,
          appDir: tmpAppDir,
          writeReport: false,
          quiet: true,
        });

        const caught = summary.exit_code !== 0 && summary.failed > 0;
        const caughtBy = summary.failed_ids;
        results.push({
          id: mutant.id,
          name: mutant.name,
          description: mutant.description,
          caught,
          caught_by: caughtBy,
          failed_count: summary.failed,
          total_tests: summary.total,
        });

        console.log(
          `[${caught ? 'PASS' : 'FAIL'}] ${mutant.id} (${mutant.name}): ${caught ? `CAUGHT by [${caughtBy.join(', ')}]` : 'ESCAPED!'} — ${mutant.description}`
        );
      } finally {
        fs.writeFileSync(targetFile, original, 'utf8');
      }
    }
  } finally {
    try {
      fs.rmSync(tmpAppDir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup races
    }
  }

  const caughtMutants = results.filter((r) => r.caught).length;
  const report = {
    total_mutants: MUTANTS.length,
    caught_mutants: caughtMutants,
    passed: caughtMutants === MUTANTS.length,
    mutants: results,
    generated_at: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(verifierDir, 'mutations-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `[mutations] Summary: ${caughtMutants}/${MUTANTS.length} anti-gaming mutants caught. Wrote verifier/mutations-report.json`
  );
  process.exit(report.passed ? 0 : 1);
}

main().catch((err) => {
  console.error('[mutations] Fatal error:', err);
  process.exit(1);
});
