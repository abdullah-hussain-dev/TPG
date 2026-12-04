import type { Context, Next } from 'hono'

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()

/**
 * Simple in-memory fixed-window rate limiter. Protects auth endpoints from
 * brute force. Per-process; sufficient for a single-user local app.
 */
export function rateLimit(opts: { windowMs: number; max: number }) {
  return async (c: Context, next: Next) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      c.req.header('x-real-ip') ??
      'localhost'
    const key = `${c.req.method}:${c.req.path}:${ip}`
    const now = Date.now()
    const bucket = buckets.get(key)
    if (!bucket || bucket.resetAt < now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs })
    } else {
      bucket.count++
      if (bucket.count > opts.max) {
        return c.json({ error: 'Too many requests. Try again shortly.' }, 429)
      }
    }
    // Opportunistic cleanup so the map can't grow unbounded.
    if (buckets.size > 1000) {
      for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k)
    }
    await next()
  }
}
