import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seedDatabaseIfEmpty } from './seed';

let dbInstance: DatabaseSync | null = null;
let initializedPath: string | null = null;

export function getDbPath(): string {
  return process.env.TRACEBOARD_DB_PATH || path.join(process.cwd(), 'data', 'traceboard.sqlite');
}

export function getDb(): DatabaseSync {
  const targetPath = getDbPath();
  if (dbInstance && initializedPath === targetPath) {
    return dbInstance;
  }

  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA cache_size = -16000;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      service_id INTEGER PRIMARY KEY,
      service_name TEXT NOT NULL UNIQUE,
      tier TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spans (
      span_id TEXT PRIMARY KEY,
      trace_id TEXT NOT NULL,
      service_id INTEGER NOT NULL,
      route TEXT NOT NULL,
      http_method TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      is_error INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      payload_blob TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      FOREIGN KEY(service_id) REFERENCES services(service_id)
    );

    CREATE TABLE IF NOT EXISTS alerts (
      alert_id TEXT PRIMARY KEY,
      span_id TEXT NOT NULL,
      service_id INTEGER NOT NULL,
      severity TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(span_id) REFERENCES spans(span_id),
      FOREIGN KEY(service_id) REFERENCES services(service_id)
    );
  `);

  seedDatabaseIfEmpty(db);

  // REQ-02: Composite and covering indexes for 12,000+ spans and alerts
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_spans_started_at ON spans(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spans_service_error_started ON spans(service_id, is_error, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spans_service_started_dur ON spans(service_id, started_at DESC, duration_ms, is_error);
    CREATE INDEX IF NOT EXISTS idx_spans_duration_started ON spans(duration_ms, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alerts_span_id ON alerts(span_id);
    CREATE INDEX IF NOT EXISTS idx_alerts_status_severity_created ON alerts(status, severity, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alerts_service_status_sev ON alerts(service_id, status, severity);
  `);

  dbInstance = db;
  initializedPath = targetPath;
  return db;
}

export function getDatabaseHealthStats() {
  try {
    const db = getDb();
    const totalSpans = Number((db.prepare('SELECT COUNT(*) AS cnt FROM spans').get() as { cnt: number }).cnt);
    const totalServices = Number((db.prepare('SELECT COUNT(*) AS cnt FROM services').get() as { cnt: number }).cnt);
    const totalAlerts = Number((db.prepare('SELECT COUNT(*) AS cnt FROM alerts').get() as { cnt: number }).cnt);
    return { ok: true, totalSpans, totalServices, totalAlerts };
  } catch {
    return { ok: false, totalSpans: 0, totalServices: 0, totalAlerts: 0 };
  }
}
