/**
 * Secret storage for AI provider API keys.
 *
 * - Keys never travel to the browser. The API only reports whether a key exists.
 * - Stored encrypted (AES-256-GCM) in the local SQLite DB.
 * - The encryption key is a machine-local 32-byte file (data/ai-key.bin, 0600).
 * - Environment variables take precedence: TPG_<PROVIDER>_API_KEY (e.g.
 *   TPG_GROQ_API_KEY). This lets users avoid storing keys in the DB entirely.
 */
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../db/index.ts'

const KEY_FILE = join(DATA_DIR, 'ai-key.bin')

function loadOrCreateKey(): Buffer {
  if (existsSync(KEY_FILE)) {
    const key = readFileSync(KEY_FILE)
    if (key.length !== 32) throw new Error('AI encryption key file is corrupted (expected 32 bytes)')
    return key
  }
  const key = randomBytes(32)
  writeFileSync(KEY_FILE, key, { mode: 0o600 })
  try {
    chmodSync(KEY_FILE, 0o600)
  } catch {
    /* best effort on unusual filesystems */
  }
  return key
}

let cachedKey: Buffer | null = null
function key(): Buffer {
  if (!cachedKey) cachedKey = loadOrCreateKey()
  return cachedKey
}

/** Format: base64(iv(12) || authTag(16) || ciphertext) */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ciphertext]).toString('base64')
}

export function decryptSecret(blob: string): string {
  const raw = Buffer.from(blob, 'base64')
  if (raw.length < 29) throw new Error('Invalid encrypted secret')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const ciphertext = raw.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', key(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/** Environment variable name for a provider key, e.g. groq → TPG_GROQ_API_KEY. */
export function envKeyName(providerId: string): string {
  return `TPG_${providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`
}

export function envKey(providerId: string): string | null {
  const value = process.env[envKeyName(providerId)]
  return value && value.trim().length > 0 ? value.trim() : null
}
