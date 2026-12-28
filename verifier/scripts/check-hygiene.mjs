import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const REQUIRED_FILES = [
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'TASK.md',
  'PLAYTEST_RUBRIC.md',
  'VERIFICATION_MATRIX.md',
  'DESIGN_CHANGELOG.md',
  'AI_TRAJECTORY.md',
  'README.md',
  'patch.diff',
  'starter/package.json',
  'starter/package-lock.json',
  'starter/next.config.ts',
  'starter/tsconfig.json',
  'starter/scripts/start-all.mjs',
  'starter/src/app/favicon.ico/route.ts',
  'solution/package.json',
  'solution/package-lock.json',
  'solution/next.config.ts',
  'solution/tsconfig.json',
  'solution/scripts/start-all.mjs',
  'solution/src/app/favicon.ico/route.ts',
  'verifier/package.json',
  'verifier/package-lock.json',
  'verifier/tsconfig.json',
  'verifier/vitest.config.ts',
  'verifier/tests/contract.spec.ts',
  'verifier/scripts/run-verifier.mjs',
  'verifier/scripts/run-ui-e2e.mjs',
  'verifier/scripts/run-mutations.mjs',
  'verifier/scripts/check-hygiene.mjs',
  'verifier/report.json',
  'verifier/ui-e2e-report.json',
  'verifier/mutations-report.json',
];

const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'out', 'data', '.tmp']);

const WIN_USER_PATH_RE = new RegExp('[A-Za-z]:\\\\' + 'Users\\\\', 'i');
const WIN_FWD_USER_PATH_RE = new RegExp('[A-Za-z]:/' + 'Users/', 'i');
const UNIX_USER_PATH_RE = new RegExp('(?:/home/|/Users/)[A-Za-z0-9._-]+/', 'g');
const SECRET_PATTERNS = [
  { label: 'GitHub PAT', re: new RegExp('gh[pousr]_' + '[A-Za-z0-9]{20,}') },
  { label: 'GitHub fine-grained token', re: new RegExp('github_pat_' + '[A-Za-z0-9_]{20,}') },
  { label: 'API secret key', re: new RegExp('sk-' + '[A-Za-z0-9]{20,}') },
  { label: 'ClawHunt key prefix', re: new RegExp('cph_' + '[A-Za-z0-9]{8,}') },
  { label: 'PEM private key', re: new RegExp('-----BEGIN ' + '(?:RSA |EC |OPENSSH )?PRIVATE KEY-----') },
];

const violations = [];

for (const rel of REQUIRED_FILES) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    violations.push(`Missing required deliverable file: ${rel}`);
  }
}

const licensePath = path.join(repoRoot, 'LICENSE');
if (fs.existsSync(licensePath)) {
  const lic = fs.readFileSync(licensePath, 'utf8');
  if (!lic.includes('MIT License')) {
    violations.push('LICENSE does not declare MIT License.');
  }
  if (!/training/i.test(lic) || !/evaluation/i.test(lic)) {
    violations.push('LICENSE must explicitly cover AI training and evaluation rights.');
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(repoRoot, full).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      walk(full);
      continue;
    }

    if (entry.name === '.env' || entry.name.startsWith('.env.')) {
      violations.push(`Forbidden environment file present: ${rel}`);
      continue;
    }

    if (entry.name.endsWith('.sqlite') || entry.name.endsWith('.db')) {
      violations.push(`Runtime database artifact must not be tracked: ${rel}`);
      continue;
    }

    const content = fs.readFileSync(full, 'utf8');

    for (const { label, re } of SECRET_PATTERNS) {
      if (re.test(content)) {
        violations.push(`Potential ${label} detected in ${rel}`);
      }
    }

    if (WIN_USER_PATH_RE.test(content) || WIN_FWD_USER_PATH_RE.test(content)) {
      violations.push(`Local Windows user absolute path detected in ${rel}`);
    }

    if (UNIX_USER_PATH_RE.test(content)) {
      violations.push(`Local Unix user absolute path detected in ${rel}`);
    }
  }
}

walk(repoRoot);

const reportPath = path.join(repoRoot, 'verifier', 'report.json');
if (fs.existsSync(reportPath)) {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (report.total !== 18 || report.passed !== 18 || report.failed !== 0) {
    violations.push(`verifier/report.json does not show 18/18 PASS (got ${report.passed}/${report.total}).`);
  }
}

const uiReportPath = path.join(repoRoot, 'verifier', 'ui-e2e-report.json');
if (fs.existsSync(uiReportPath)) {
  const ui = JSON.parse(fs.readFileSync(uiReportPath, 'utf8'));
  if (ui.total !== 8 || ui.passed !== 8 || ui.failed !== 0 || ui.console_errors !== 0 || ui.failed_http_requests !== 0) {
    violations.push('verifier/ui-e2e-report.json does not show 8/8 PASS with 0 errors.');
  }
}

const mutPath = path.join(repoRoot, 'verifier', 'mutations-report.json');
if (fs.existsSync(mutPath)) {
  const mut = JSON.parse(fs.readFileSync(mutPath, 'utf8'));
  if (mut.total_mutants !== 4 || mut.caught_mutants !== 4 || !mut.passed) {
    violations.push('verifier/mutations-report.json does not show 4/4 mutants caught.');
  }
}

const matrixPath = path.join(repoRoot, 'VERIFICATION_MATRIX.md');
if (fs.existsSync(matrixPath)) {
  const matrix = fs.readFileSync(matrixPath, 'utf8');
  for (let i = 1; i <= 7; i += 1) {
    if (!matrix.includes(`REQ-0${i}`)) violations.push(`VERIFICATION_MATRIX.md missing REQ-0${i}`);
  }
  for (let i = 1; i <= 18; i += 1) {
    const tid = `T-${String(i).padStart(2, '0')}`;
    if (!matrix.includes(tid)) violations.push(`VERIFICATION_MATRIX.md missing ${tid}`);
  }
  for (let i = 1; i <= 4; i += 1) {
    if (!matrix.includes(`M${i}`)) violations.push(`VERIFICATION_MATRIX.md missing M${i}`);
  }
  if (!matrix.includes('UI-01') || !matrix.includes('UI-08') || !matrix.includes('R-01') || !matrix.includes('R-06')) {
    violations.push('VERIFICATION_MATRIX.md missing UI-01..UI-08 or R-01..R-06 references');
  }
}

if (violations.length > 0) {
  console.error('[hygiene] FAIL — Violations detected:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `[hygiene] PASS — All ${REQUIRED_FILES.length} required files & lockfiles verified; MIT license, third-party notices, matrix sync (REQ-01..07 / T-01..18 / UI-01..08 / R-01..06 / M1..M4), zero secrets, zero runtime DBs, and zero local user paths confirmed.`
);
