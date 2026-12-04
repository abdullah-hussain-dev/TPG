import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError, assertString, asObject, assertOptionalString } from '../lib/validate.ts'

export const settingsRoutes = new Hono()

const ALLOWED_KEYS = new Set([
  'institution',
  'default_board',
  'default_class',
  'default_subject',
  'onboarding_complete',
])

/** GET /api/settings — all settings for the signed-in user. */
settingsRoutes.get('/', (c) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  const rows = db.prepare('SELECT key, value FROM settings WHERE user_id = ?').all(user.id) as {
    key: string
    value: string
  }[]
  return c.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) })
})

/** POST /api/settings — upsert one or more key/values. */
settingsRoutes.post('/', async (c) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  const body = asObject(await c.req.json().catch(() => null))

  const upsert = db.prepare(
    `INSERT INTO settings (user_id, key, value) VALUES (?, ?, ?)
     ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value`,
  )
  const written: string[] = []
  for (const [key, rawValue] of Object.entries(body)) {
    if (!ALLOWED_KEYS.has(key)) throw new HttpError(400, `Unknown setting: ${key}`)
    const value = key === 'institution' || key === 'onboarding_complete'
      ? assertString(rawValue, key, { max: 200 })
      : assertOptionalString(rawValue, key, 200) ?? ''
    upsert.run(user.id, key, value)
    written.push(key)
  }
  return c.json({ ok: true, written })
})
