/**
 * TPG server entry. Single Node process serving the API and (in production)
 * the built React app. Dev mode: `pnpm dev` runs this plus Vite.
 */
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { logger } from './lib/logger.ts'
import { migrate } from './db/migrate.ts'
import { db } from './db/index.ts'
import { authRoutes } from './routes/auth.ts'
import { aiRoutes } from './routes/ai.ts'
import { booksRoutes } from './routes/books.ts'
import { questionsRoutes } from './routes/questions.ts'
import { papersRoutes } from './routes/papers.ts'
import { sharesRoutes } from './routes/shares.ts'
import { exportsRoutes } from './routes/exports.ts'
import { settingsRoutes } from './routes/settings.ts'
import { statsRoutes } from './routes/stats.ts'
import { HttpError } from './lib/validate.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const app = new Hono()

migrate()

// A background import cannot survive a process restart. Mark those rows
// honestly instead of leaving them stuck on "processing" forever.
db.prepare(
  `UPDATE books SET status = 'error',
     status_detail = 'Processing was interrupted by a server restart. Re-import this book.'
   WHERE status = 'processing'`,
).run()

app.use('*', async (c, next) => {
  const start = performance.now()
  await next()
  logger.info(`${c.req.method} ${c.req.path} ${c.res.status} ${Math.round(performance.now() - start)}ms`)
})

app.route('/api/auth', authRoutes)
app.route('/api/ai', aiRoutes)
app.route('/api/books', booksRoutes)
app.route('/api/questions', questionsRoutes)
app.route('/api/papers', papersRoutes)
app.route('/api/papers', exportsRoutes)
app.route('/api', sharesRoutes)
app.route('/api/settings', settingsRoutes)
app.route('/api/stats', statsRoutes)

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.message }, err.status as ContentfulStatusCode)
  }
  logger.error(`Unhandled error on ${c.req.method} ${c.req.path}:`, err)
  return c.json({ error: 'Internal server error' }, 500)
})

app.notFound((c) => {
  // In production, unknown non-API paths serve the SPA; if dist is missing we say so.
  return c.json({ error: 'Not found' }, 404)
})

// Production: serve the built frontend. Never claimed to work if dist is absent.
const distDir = join(__dirname, '..', 'dist')
if (existsSync(distDir)) {
  app.use('*', serveStatic({ root: distDir, rewriteRequestPath: (p) => (p === '/' ? '/index.html' : p) }))
  app.get('*', serveStatic({ root: distDir, rewriteRequestPath: () => '/index.html' }))
  logger.info(`Serving built frontend from ${distDir}`)
} else {
  logger.info('No dist/ build found — API-only mode (run `pnpm build` or use `pnpm dev`)')
}

const port = Number(process.env.TPG_PORT ?? 8787)
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
  logger.info(`TPG server listening on http://127.0.0.1:${info.port}`)
})
