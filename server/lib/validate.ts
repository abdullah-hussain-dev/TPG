/** Minimal validation helpers — no heavyweight schema library needed at this stage. */

export class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function badRequest(message: string): never {
  throw new HttpError(400, message)
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function assertEmail(value: unknown, field = 'email'): string {
  if (typeof value !== 'string' || !EMAIL_RE.test(value) || value.length > 254) {
    badRequest(`${field} must be a valid email address`)
  }
  return value.toLowerCase()
}

export function assertString(
  value: unknown,
  field: string,
  opts: { min?: number; max?: number } = {},
): string {
  const { min = 1, max = 500 } = opts
  if (typeof value !== 'string') badRequest(`${field} is required`)
  const trimmed = value.trim()
  if (trimmed.length < min) badRequest(`${field} must be at least ${min} characters`)
  if (trimmed.length > max) badRequest(`${field} must be at most ${max} characters`)
  return trimmed
}

export function assertOneOf(value: unknown, field: string, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    badRequest(`${field} must be one of: ${allowed.join(', ')}`)
  }
  return value
}

export function assertOptionalString(
  value: unknown,
  field: string,
  max = 300,
): string | null {
  if (value === undefined || value === null || value === '') return null
  return assertString(value, field, { max })
}

/** Coerce an unknown JSON body safely; returns {} on non-objects. */
export function asObject(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {}
}
