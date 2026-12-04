/**
 * Backup: creates a consistent snapshot of the SQLite database using
 * `VACUUM INTO` (safe while the app is running under WAL), and copies the
 * local encryption key file when it exists.
 *
 * Restoring: with the app stopped, copy the snapshot over data/tpg.db and the
 * matching .key file over data/ai-key.bin. Restoring without the key file is
 * safe but stored AI provider keys become unreadable and must be re-entered.
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, statSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dataDir = join(__dirname, '..', 'data')
const dbPath = join(dataDir, 'tpg.db')
const keyPath = join(dataDir, 'ai-key.bin')
const backupDir = join(dataDir, 'backups')
mkdirSync(backupDir, { recursive: true })

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const dest = join(backupDir, `tpg-${stamp}.db`)

if (!existsSync(dbPath)) {
  console.error(`No database found at ${dbPath}. Start TPG once, then run the backup.`)
  process.exit(1)
}

const source = new DatabaseSync(dbPath, { readOnly: true })
source.exec(`VACUUM INTO '${dest}'`)
source.close()

try {
  // Backups contain password hashes and encrypted key blobs — keep them private.
  chmodSync(dest, 0o600)
} catch {
  /* best effort on unusual filesystems */
}

const { size } = statSync(dest)
console.log(`Backup written: ${dest} (${(size / 1024).toFixed(1)} KiB)`)

if (existsSync(keyPath)) {
  const keyDest = dest.replace(/\.db$/, '.key')
  copyFileSync(keyPath, keyDest)
  try {
    chmodSync(keyDest, 0o600)
  } catch {
    /* best effort on unusual filesystems */
  }
  console.log(`Encryption key copied: ${keyDest} (keep backups private)`)
} else {
  console.log('No AI key file present — nothing extra to copy.')
}
