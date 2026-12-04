import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import { db } from '../db/index.ts'
import { hashPassword, verifyPassword } from '../lib/password.ts'
import {
  SESSION_COOKIE,
  clearCookieHeader,
  createSession,
  destroySession,
  getSessionUser,
  sessionCookieHeader,
  type SessionUser,
} from '../lib/session.ts'
import { rateLimit } from '../lib/ratelimit.ts'
import {
  HttpError,
  assertEmail,
  assertOptionalString,
  assertString,
  asObject,
  badRequest,
} from '../lib/validate.ts'
import { logger } from '../lib/logger.ts'

export const authRoutes = new Hono<{ Variables: { user: SessionUser } }>()

/** Require an authenticated user; attaches it to context. */
export const requireUser: MiddlewareHandler<{ Variables: { user: SessionUser } }> = async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  c.set('user', user)
  await next()
}

function countUsers(): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
}

function audit(userId: number | null, action: string, entity: string, detail: unknown): void {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    userId,
    action,
    entity,
    JSON.stringify(detail ?? null),
  )
}

// Rate-limit all auth mutations (brute-force protection).
authRoutes.use('*', rateLimit({ windowMs: 60_000, max: 30 }))

/** Is this install freshly set up (no accounts)? Drives the onboarding flow. */
authRoutes.get('/bootstrap', (c) => {
  return c.json({ needsSetup: countUsers() === 0 })
})

authRoutes.post('/register', async (c) => {
  const body = asObject(await c.req.json().catch(() => null))
  const email = assertEmail(body.email)
  const name = assertString(body.name, 'name', { min: 2, max: 100 })
  const password = assertString(body.password, 'password', { min: 8, max: 200 })
  const institution = assertOptionalString(body.institution, 'institution', 200)

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email)
  if (existing) throw new HttpError(409, 'An account with this email already exists')

  const isFirst = countUsers() === 0
  const role = isFirst ? 'teacher' : 'student' // first account is the owner/admin teacher

  const result = db
    .prepare('INSERT INTO users (email, password_hash, name, role, institution) VALUES (?, ?, ?, ?, ?)')
    .run(email, await hashPassword(password), name, role, institution)
  const userId = Number(result.lastInsertRowid)

  const { token, maxAgeSeconds } = createSession(userId)
  audit(userId, 'register', 'user', { email, role })
  logger.info(`New account registered: ${email} (${role})`)
  return c.newResponse(
    JSON.stringify({ user: { id: userId, email, name, role, institution } }),
    201,
    { 'content-type': 'application/json', 'set-cookie': sessionCookieHeader(token, maxAgeSeconds) },
  )
})

authRoutes.post('/login', async (c) => {
  const body = asObject(await c.req.json().catch(() => null))
  const email = assertEmail(body.email)
  const password = assertString(body.password, 'password', { min: 1 })

  const row = db.prepare('SELECT id, password_hash, name, role, institution FROM users WHERE email = ?').get(email) as
    | { id: number; password_hash: string; name: string; role: string; institution: string | null }
    | undefined
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    throw new HttpError(401, 'Incorrect email or password')
  }

  const { token, maxAgeSeconds } = createSession(row.id)
  audit(row.id, 'login', 'user', { email })
  return c.newResponse(
    JSON.stringify({ user: { id: row.id, email, name: row.name, role: row.role, institution: row.institution } }),
    200,
    { 'content-type': 'application/json', 'set-cookie': sessionCookieHeader(token, maxAgeSeconds) },
  )
})

authRoutes.post('/logout', (c) => {
  destroySession(c)
  return c.newResponse(JSON.stringify({ ok: true }), 200, {
    'content-type': 'application/json',
    'set-cookie': clearCookieHeader(),
  })
})

authRoutes.get('/me', (c) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  return c.json({ user })
})

// Convenience for later stages: other route modules import this helper.
export { getSessionUser, SESSION_COOKIE, badRequest }
