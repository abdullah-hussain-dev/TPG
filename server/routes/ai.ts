/**
 * AI configuration and generation routes. Teacher-only. API keys are write-only
 * from the browser's perspective — they are never returned by any endpoint.
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError, asObject, assertOneOf, assertString, assertOptionalString } from '../lib/validate.ts'
import { rateLimit } from '../lib/ratelimit.ts'
import { decryptSecret, encryptSecret, envKey, envKeyName } from '../lib/secrets.ts'
import {
  PROVIDERS,
  aiChat,
  aiListModels,
  getProvider,
  type ResolvedAIConfig,
} from '../ai/providers.ts'
import { GEN_TYPES, generate, type GenType } from '../ai/generation.ts'
import { logger } from '../lib/logger.ts'

export const aiRoutes = new Hono<{ Variables: { userId: number } }>()

aiRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  if (user.role !== 'teacher') throw new HttpError(403, 'Teacher account required')
  c.set('userId', user.id)
  await next()
})

/** Resolve the active provider config for a user, including the secret (server-side only). */
export function resolveActiveConfig(userId: number): ResolvedAIConfig | null {
  const row = db
    .prepare('SELECT provider_id, model_id, params_json FROM ai_configs WHERE user_id = ? AND is_active = 1')
    .get(userId) as { provider_id: string; model_id: string | null; params_json: string | null } | undefined
  if (!row) return null
  let preset = getProvider(row.provider_id)
  if (!preset) return null

  // Local providers may run on a non-default host/port.
  if (preset.local && row.params_json) {
    try {
      const params = JSON.parse(row.params_json) as { baseUrl?: unknown }
      if (typeof params.baseUrl === 'string' && /^https?:\/\//i.test(params.baseUrl) && params.baseUrl.length <= 300) {
        preset = { ...preset, baseUrl: params.baseUrl.replace(/\/+$/, '') }
      }
    } catch {
      /* ignore malformed params */
    }
  }

  let apiKey = envKey(preset.id)
  let keySource: ResolvedAIConfig['keySource'] = apiKey ? 'env' : 'none'
  if (!apiKey) {
    const keyRow = db
      .prepare('SELECT encrypted_blob FROM key_store WHERE user_id = ? AND provider_id = ?')
      .get(userId, preset.id) as { encrypted_blob: string } | undefined
    if (keyRow) {
      try {
        apiKey = decryptSecret(keyRow.encrypted_blob)
        keySource = 'vault'
      } catch (err) {
        logger.error(`Could not decrypt key for provider ${preset.id}:`, err)
        apiKey = null
      }
    }
  }
  return { preset, model: row.model_id || preset.defaultModel, apiKey, keySource }
}

function activeInfo(userId: number) {
  const row = db
    .prepare('SELECT provider_id, model_id, params_json FROM ai_configs WHERE user_id = ? AND is_active = 1')
    .get(userId) as { provider_id: string; model_id: string | null; params_json: string | null } | undefined
  const resolved = resolveActiveConfig(userId)
  let baseUrl: string | null = null
  if (row?.params_json) {
    try {
      const params = JSON.parse(row.params_json) as { baseUrl?: unknown }
      if (typeof params.baseUrl === 'string') baseUrl = params.baseUrl
    } catch {
      /* ignore */
    }
  }
  return {
    configured: row ? true : false,
    providerId: row?.provider_id ?? null,
    modelId: row?.model_id ?? resolved?.preset.defaultModel ?? null,
    baseUrl,
    hasKey: resolved ? resolved.apiKey !== null : false,
    keySource: resolved?.keySource ?? 'none',
    envVarName: row ? envKeyName(row.provider_id) : null,
  }
}

/** GET /api/ai/providers — preset catalogue (no secrets). */
aiRoutes.get('/providers', (c) => {
  return c.json({
    providers: PROVIDERS.map((p) => ({
      ...p,
      envVarName: envKeyName(p.id),
      configured: Boolean(
        db
          .prepare('SELECT 1 FROM ai_configs WHERE user_id = ? AND provider_id = ?')
          .get(c.get('userId'), p.id),
      ),
      hasKey: Boolean(
        db.prepare('SELECT 1 FROM key_store WHERE user_id = ? AND provider_id = ?').get(c.get('userId'), p.id),
      ) || Boolean(envKey(p.id)),
    })),
  })
})

/** GET /api/ai/config — active configuration summary (no key material). */
aiRoutes.get('/config', (c) => {
  return c.json({ config: activeInfo(c.get('userId')) })
})

/** PUT /api/ai/config — select provider/model and optionally store an API key. */
aiRoutes.put('/config', async (c) => {
  const userId = c.get('userId')
  const body = asObject(await c.req.json().catch(() => null))
  const providerId = assertOneOf(body.providerId, 'providerId', PROVIDERS.map((p) => p.id))
  const preset = getProvider(providerId)!

  const modelId = body.modelId === undefined || body.modelId === null || body.modelId === ''
    ? preset.defaultModel
    : assertString(body.modelId, 'modelId', { max: 200 })

  if (body.apiKey !== undefined && body.apiKey !== null) {
    const apiKey = assertString(body.apiKey, 'apiKey', { min: 4, max: 500 })
    db.prepare(
      `INSERT INTO key_store (user_id, provider_id, encrypted_blob) VALUES (?, ?, ?)
       ON CONFLICT (user_id, provider_id) DO UPDATE SET encrypted_blob = excluded.encrypted_blob`,
    ).run(userId, providerId, encryptSecret(apiKey))
  }

  let paramsJson: string | null = null
  if (body.baseUrl !== undefined && body.baseUrl !== null && body.baseUrl !== '') {
    if (!preset.local) throw new HttpError(400, 'A custom base URL is only supported for local providers')
    const baseUrl = assertString(body.baseUrl, 'baseUrl', { max: 300 })
    try {
      const u = new URL(baseUrl)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol')
    } catch {
      throw new HttpError(400, 'baseUrl must be a valid http(s) URL')
    }
    paramsJson = JSON.stringify({ baseUrl: baseUrl.replace(/\/+$/, '') })
  }

  db.prepare('UPDATE ai_configs SET is_active = 0 WHERE user_id = ?').run(userId)
  db.prepare(
    `INSERT INTO ai_configs (user_id, provider_id, model_id, params_json, is_active) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT (user_id, provider_id) DO UPDATE SET
       model_id = excluded.model_id,
       params_json = excluded.params_json,
       is_active = 1`,
  ).run(userId, providerId, modelId, paramsJson)

  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    userId, 'ai.config.update', 'ai_config', JSON.stringify({ providerId, modelId, keyProvided: body.apiKey !== undefined }),
  )
  return c.json({ config: activeInfo(userId) })
})

/** DELETE /api/ai/config — deactivate the current provider. */
aiRoutes.delete('/config', (c) => {
  const userId = c.get('userId')
  db.prepare('UPDATE ai_configs SET is_active = 0 WHERE user_id = ?').run(userId)
  return c.json({ config: activeInfo(userId) })
})

/** DELETE /api/ai/key/:providerId — remove a stored key. */
aiRoutes.delete('/key/:providerId', (c) => {
  const userId = c.get('userId')
  const providerId = assertOneOf(c.req.param('providerId'), 'providerId', PROVIDERS.map((p) => p.id))
  db.prepare('DELETE FROM key_store WHERE user_id = ? AND provider_id = ?').run(userId, providerId)
  return c.json({ ok: true, config: activeInfo(userId) })
})

/** GET /api/ai/models?providerId= — list models from the provider (best effort). */
aiRoutes.get('/models', async (c) => {
  const userId = c.get('userId')
  const requested = c.req.query('providerId')
  let cfg = resolveActiveConfig(userId)
  if (requested) {
    const preset = getProvider(requested)
    if (!preset) throw new HttpError(400, 'Unknown provider')
    let apiKey = envKey(preset.id)
    if (!apiKey) {
      const row = db
        .prepare('SELECT encrypted_blob FROM key_store WHERE user_id = ? AND provider_id = ?')
        .get(userId, preset.id) as { encrypted_blob: string } | undefined
      if (row) {
        try {
          apiKey = decryptSecret(row.encrypted_blob)
        } catch {
          apiKey = null
        }
      }
    }
    cfg = { preset, model: preset.defaultModel, apiKey, keySource: apiKey ? 'vault' : 'none' }
  }
  if (!cfg) throw new HttpError(400, 'No AI provider is configured')
  const models = await aiListModels(cfg)
  return c.json({ providerId: cfg.preset.id, defaultModel: cfg.preset.defaultModel, models })
})

/** POST /api/ai/test — connectivity + key check with a minimal request. */
aiRoutes.post('/test', async (c) => {
  const userId = c.get('userId')
  const cfg = resolveActiveConfig(userId)
  if (!cfg) throw new HttpError(400, 'No AI provider is configured')
  const started = Date.now()
  try {
    const reply = await aiChat(cfg, [{ role: 'user', content: 'Reply with exactly: OK' }], {
      maxTokens: 12,
      temperature: 0,
    })
    return c.json({
      ok: true,
      providerId: cfg.preset.id,
      model: cfg.model,
      latencyMs: Date.now() - started,
      reply: reply.slice(0, 200),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(`AI test failed for provider ${cfg.preset.id}: ${message}`)
    return c.json({ ok: false, error: message }, 502)
  }
})

/** POST /api/ai/generate — grounded question generation. */
aiRoutes.post('/generate', rateLimit({ windowMs: 60_000, max: 12 }), async (c) => {
  const userId = c.get('userId')
  const body = asObject(await c.req.json().catch(() => null))

  const bookId = Number(body.bookId)
  if (!Number.isInteger(bookId)) throw new HttpError(400, 'bookId is required')
  const book = db
    .prepare('SELECT id, owner_id, title, subject, class_level, board FROM books WHERE id = ?')
    .get(bookId) as
    | { id: number; owner_id: number; title: string; subject: string | null; class_level: string | null; board: string | null }
    | undefined
  if (!book) throw new HttpError(400, 'Unknown book')
  if (book.owner_id !== userId) throw new HttpError(403, 'This book belongs to another account')

  const chapterId = body.chapterId === undefined || body.chapterId === null ? null : Number(body.chapterId)
  let chapterTitle: string | null = null
  if (chapterId !== null) {
    if (!Number.isInteger(chapterId)) throw new HttpError(400, 'chapterId must be an integer')
    const chapter = db
      .prepare('SELECT id, title FROM chapters WHERE id = ? AND book_id = ?')
      .get(chapterId, bookId) as { id: number; title: string } | undefined
    if (!chapter) throw new HttpError(400, 'Unknown chapter for this book')
    chapterTitle = chapter.title
  }

  const topicId = body.topicId === undefined || body.topicId === null ? null : Number(body.topicId)
  if (topicId !== null && !Number.isInteger(topicId)) throw new HttpError(400, 'topicId must be an integer')

  const rawTypes = Array.isArray(body.types) ? body.types : ['mcq', 'short']
  const types = rawTypes.filter((t): t is string => typeof t === 'string' && (GEN_TYPES as readonly string[]).includes(t))
  if (types.length === 0) throw new HttpError(400, `types must include at least one of: ${GEN_TYPES.join(', ')}`)

  const countRaw = Number(body.count ?? 5)
  if (!Number.isInteger(countRaw) || countRaw < 1 || countRaw > 20) {
    throw new HttpError(400, 'count must be between 1 and 20')
  }
  const difficulty = assertOneOf(body.difficulty ?? 'medium', 'difficulty', ['easy', 'medium', 'hard']) as
    | 'easy'
    | 'medium'
    | 'hard'
  const marks = body.marks === undefined || body.marks === null ? null : Number(body.marks)
  if (marks !== null && (!Number.isInteger(marks) || marks < 1 || marks > 50)) {
    throw new HttpError(400, 'marks must be between 1 and 50')
  }
  const mode = assertOneOf(body.mode ?? 'auto', 'mode', ['auto', 'ai', 'rules']) as 'auto' | 'ai' | 'rules'
  const instructions = assertOptionalString(body.instructions, 'instructions', 1000)

  const active = resolveActiveConfig(userId)

  try {
    const result = await generate(
      userId,
      {
        book: {
          id: book.id,
          title: book.title,
          subject: book.subject,
          classLevel: book.class_level,
          board: book.board,
        },
        chapterId,
        chapterTitle,
        topicId,
        types: types as GenType[],
        count: countRaw,
        difficulty,
        marks,
        instructions,
        mode,
      },
      active,
    )

    db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
      userId, 'ai.generate', 'question',
      JSON.stringify({ bookId, chapterId, mode: result.mode, provider: result.provider, created: result.created }),
    )

    return c.json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const isSetupProblem = message.includes('No AI provider') || message.includes('no extracted text')
    logger.warn(`Generation failed (book ${bookId}): ${message}`)
    return c.json({ error: message }, isSetupProblem ? 400 : 502)
  }
})

/** Small helper for other modules that need the current provider name. */
export function activeProviderId(userId: number): string | null {
  const row = db
    .prepare('SELECT provider_id FROM ai_configs WHERE user_id = ? AND is_active = 1')
    .get(userId) as { provider_id: string } | undefined
  return row?.provider_id ?? null
}
