import { createHash, randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import { db } from '../db/index.ts'

export const SESSION_COOKIE = 'tpg_session'
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14 // 14 days

export interface SessionUser {
  id: number
  email: string
  name: string
  role: 'teacher' | 'student'
  institution: string | null
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).update('tpg-session-v1').digest('hex')
}

export function createSession(userId: number): { token: string; maxAgeSeconds: number } {
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()
  db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    hashToken(token),
    expiresAt,
  )
  return { token, maxAgeSeconds: SESSION_TTL_MS / 1000 }
}

export function getSessionUser(c: Context): SessionUser | null {
  const cookie = c.req.header('cookie') ?? ''
  const match = cookie
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${SESSION_COOKIE}=`))
  if (!match) return null
  const token = decodeURIComponent(match.slice(SESSION_COOKIE.length + 1))
  if (!token || token.length > 128) return null

  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.institution, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token)) as
    | { id: number; email: string; name: string; role: string; institution: string | null; expires_at: string }
    | undefined
  if (!row) return null

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
    return null
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as SessionUser['role'],
    institution: row.institution,
  }
}

export function destroySession(c: Context): void {
  const cookie = c.req.header('cookie') ?? ''
  const match = cookie
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${SESSION_COOKIE}=`))
  if (!match) return
  const token = decodeURIComponent(match.slice(SESSION_COOKIE.length + 1))
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

export function sessionCookieHeader(token: string, maxAgeSeconds: number): string {
  // __Host- prefix requires Secure; we're plain-http on localhost, so use a plain
  // name with HttpOnly + SameSite=Lax. Path-scoped to /api-free root.
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}; Path=/`
}

export function clearCookieHeader(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/`
}
