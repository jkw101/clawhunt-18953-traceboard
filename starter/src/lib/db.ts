import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seedDatabaseIfEmpty } from './seed';

let dbInstance: DatabaseSync | null = null;
let initializedPath: string | null = null;

export function getDbPath(): string {
  return process.env.TRACEBOARD_DB_PATH || path.join(process.cwd(), 'data', 'traceboard.sqlite');
}

/**
 * STARTER BOTTLENECK (REQ-02):
 * Creates services, spans, and alerts tables with NO secondary or composite indexes,
 * causing full-table scans and temporary B-tree sorts on 12,000 rows.
 */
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
  db.exec('PRAGMA busy_timeout = 5000;');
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
