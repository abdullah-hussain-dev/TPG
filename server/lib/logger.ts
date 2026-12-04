import { mkdirSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const logDir = join(__dirname, '..', '..', 'data', 'logs')
try {
  mkdirSync(logDir, { recursive: true })
} catch {
  // Logging must never crash the app; console output still works.
}

function stamp(): string {
  return new Date().toISOString()
}

function write(level: string, args: unknown[]): void {
  const line = `[${stamp()}] ${level} ${args.map(String).join(' ')}`
  if (level === 'ERROR') console.error(line)
  else console.log(line)
  try {
    appendFileSync(join(logDir, 'tpg.log'), line + '\n')
  } catch {
    /* ignore */
  }
}

export const logger = {
  info: (...args: unknown[]) => write('INFO ', args),
  warn: (...args: unknown[]) => write('WARN ', args),
  error: (...args: unknown[]) => write('ERROR', args),
}
