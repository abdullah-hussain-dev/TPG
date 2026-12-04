import { db } from './index.ts'
import { migrations } from './migrations.ts'
import { logger } from '../lib/logger.ts'

export function migrate(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`)

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => (r as { version: number }).version),
  )

  for (const m of migrations) {
    if (applied.has(m.version)) continue
    try {
      // Some migrations rebuild tables (SQLite can't alter CHECK constraints),
      // so FK enforcement is paused around DDL. Application-level validation
      // still guards every write.
      db.exec('PRAGMA foreign_keys = OFF')
      db.exec('BEGIN')
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(m.version, m.name)
      db.exec('COMMIT')
      db.exec('PRAGMA foreign_keys = ON')
      logger.info(`Migration ${m.version} (${m.name}) applied`)
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* not in a transaction */
      }
      try {
        db.exec('PRAGMA foreign_keys = ON')
      } catch {
        /* ignore */
      }
      logger.error(`Migration ${m.version} (${m.name}) FAILED:`, err)
      throw err
    }
  }
}
