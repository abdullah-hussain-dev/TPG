/**
 * Question bank CRUD with filtering and search. Every question is
 * owner-scoped. AI-origin questions are only marked verified when a teacher
 * approves them AND a source reference exists.
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import {
  HttpError,
  assertOptionalString,
  assertString,
  asObject,
  assertOneOf,
} from '../lib/validate.ts'

export const QUESTION_TYPES = [
  'mcq',
  'short',
  'long',
  'fill_blank',
  'true_false',
  'definition',
  'numerical',
  'structured',
] as const
const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
const STATUSES = ['draft', 'approved', 'rejected'] as const

export const questionsRoutes = new Hono<{ Variables: { userId: number } }>()

questionsRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  if (user.role !== 'teacher') throw new HttpError(403, 'Teacher account required')
  c.set('userId', user.id)
  await next()
})

interface QuestionRow {
  id: number
  owner_id: number
  type: string
  text: string
  options_json: string | null
  answer: string | null
  explanation: string | null
  marks: number
  difficulty: string
  board: string | null
  class_level: string | null
  subject: string | null
  chapter_id: number | null
  topic_id: number | null
  book_id: number | null
  source_ref: string | null
  origin: string
  generation_method: string | null
  verified: number
  status: string
  tags_json: string | null
  created_at: string
  updated_at: string
}

function serialize(q: QuestionRow) {
  return {
    id: q.id,
    type: q.type,
    text: q.text,
    options: q.options_json ? (JSON.parse(q.options_json) as string[]) : null,
    answer: q.answer,
    explanation: q.explanation,
    marks: q.marks,
    difficulty: q.difficulty,
    board: q.board,
    classLevel: q.class_level,
    subject: q.subject,
    chapterId: q.chapter_id,
    topicId: q.topic_id,
    bookId: q.book_id,
    sourceRef: q.source_ref,
    origin: q.origin,
    generationMethod: q.generation_method,
    verified: q.verified === 1,
    status: q.status,
    tags: q.tags_json ? (JSON.parse(q.tags_json) as string[]) : [],
    createdAt: q.created_at,
    updatedAt: q.updated_at,
  }
}

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`)
}

/** Questions referenced by a finalized paper must stay stable. */
function finalPaperUsing(questionId: number, ownerId: number): { id: number; title: string } | null {
  return (
    (db
      .prepare(
        `SELECT p.id, p.title FROM paper_questions pq
         JOIN paper_sections ps ON ps.id = pq.section_id
         JOIN papers p ON p.id = ps.paper_id
         WHERE pq.question_id = ? AND p.owner_id = ? AND p.status = 'final'
         LIMIT 1`,
      )
      .get(questionId, ownerId) as { id: number; title: string } | undefined) ?? null
  )
}

function assertNotInFinalPaper(questionId: number, ownerId: number): void {
  const paper = finalPaperUsing(questionId, ownerId)
  if (paper) {
    throw new HttpError(
      409,
      `This question is used in final paper “${paper.title}”. Reopen that paper before editing or deleting it.`,
    )
  }
}

/** Validate + normalize a question payload. Returns columns for INSERT/UPDATE. */
function normalizeQuestion(
  body: Record<string, unknown>,
  userId: number,
  { partial = false }: { partial?: boolean } = {},
): Partial<{
  type: string
  text: string
  options_json: string | null
  answer: string | null
  explanation: string | null
  marks: number
  difficulty: string
  board: string | null
  class_level: string | null
  subject: string | null
  chapter_id: number | null
  topic_id: number | null
  book_id: number | null
  source_ref: string | null
  status: string
  tags_json: string | null
}> {
  const out: ReturnType<typeof normalizeQuestion> = {}
  // On create (partial=false) an absent optional field is simply skipped;
  // required-field presence is enforced at the call site.
  const has = (k: string) => (partial ? k in body : body[k] !== undefined)

  if (has('type')) {
    out.type = assertOneOf(body.type, 'type', QUESTION_TYPES)
  }
  if (has('text')) {
    out.text = assertString(body.text, 'question text', { min: 3, max: 2000 })
  }
  if (has('marks')) {
    const marks = Number(body.marks)
    if (!Number.isInteger(marks) || marks < 1 || marks > 100) {
      throw new HttpError(400, 'marks must be an integer between 1 and 100')
    }
    out.marks = marks
  }
  if (has('difficulty')) {
    out.difficulty = assertOneOf(body.difficulty, 'difficulty', DIFFICULTIES)
  }
  if (has('status')) {
    out.status = assertOneOf(body.status, 'status', STATUSES)
  }
  if ('answer' in body || !partial) {
    out.answer = assertOptionalString(body.answer, 'answer', 2000)
  }
  if ('explanation' in body || !partial) {
    out.explanation = assertOptionalString(body.explanation, 'explanation', 3000)
  }
  if ('source_ref' in body || !partial) {
    out.source_ref = assertOptionalString(body.source_ref, 'source_ref', 300)
  }
  if ('board' in body || !partial) {
    out.board = assertOptionalString(body.board, 'board', 100)
  }
  if ('class_level' in body || !partial) {
    out.class_level = assertOptionalString(body.class_level, 'class_level', 50)
  }
  if ('subject' in body || !partial) {
    out.subject = assertOptionalString(body.subject, 'subject', 100)
  }
  if ('tags' in body || !partial) {
    const raw = body.tags
    let tags: string[] = []
    if (typeof raw === 'string') tags = raw.split(',').map((t) => t.trim()).filter(Boolean)
    else if (Array.isArray(raw)) tags = raw.map((t) => String(t).trim()).filter(Boolean)
    if (tags.length > 12) throw new HttpError(400, 'At most 12 tags')
    for (const t of tags) if (t.length > 40) throw new HttpError(400, 'Tags must be at most 40 characters')
    out.tags_json = tags.length > 0 ? JSON.stringify(tags) : null
  }

  // MCQs must carry options; other types must not.
  if ('options' in body || !partial) {
    const opts = body.options
    const type = out.type
    if (opts === undefined || opts === null || (Array.isArray(opts) && opts.length === 0)) {
      out.options_json = null
    } else {
      if (!Array.isArray(opts)) throw new HttpError(400, 'options must be an array of strings')
      const list = opts.map((o) => String(o).trim()).filter(Boolean)
      if (type === 'mcq') {
        if (list.length < 2 || list.length > 6) {
          throw new HttpError(400, 'MCQs need 2–6 non-empty options')
        }
      }
      for (const o of list) if (o.length > 300) throw new HttpError(400, 'Options must be at most 300 characters')
      out.options_json = JSON.stringify(list)
    }
  }

  // Required answers for objective types.
  const finalType = out.type
  if (finalType && ['mcq', 'fill_blank', 'true_false'].includes(finalType) && !partial) {
    if (!out.answer) throw new HttpError(400, `${finalType} questions require an answer`)
  }

  // Cross-check book/chapter/topic ownership.
  for (const [key, column] of [['book_id', 'book_id'], ['chapter_id', 'chapter_id'], ['topic_id', 'topic_id']] as const) {
    if (body[key] === undefined || body[key] === null || body[key] === '') {
      if (!partial) out[column] = null
      continue
    }
    const idVal = Number(body[key])
    if (!Number.isInteger(idVal)) throw new HttpError(400, `${key} must be an integer`)
    if (column === 'book_id') {
      const b = db.prepare('SELECT owner_id FROM books WHERE id = ?').get(idVal) as { owner_id: number } | undefined
      if (!b || b.owner_id !== userId) throw new HttpError(400, 'Unknown book')
      out.book_id = idVal
    } else if (column === 'chapter_id') {
      const ch = db
        .prepare('SELECT b.owner_id FROM chapters ch JOIN books b ON b.id = ch.book_id WHERE ch.id = ?')
        .get(idVal) as { owner_id: number } | undefined
      if (!ch || ch.owner_id !== userId) throw new HttpError(400, 'Unknown chapter')
      out.chapter_id = idVal
    } else {
      const t = db
        .prepare(
          `SELECT b.owner_id FROM topics t JOIN chapters ch ON ch.id = t.chapter_id
           JOIN books b ON b.id = ch.book_id WHERE t.id = ?`,
        )
        .get(idVal) as { owner_id: number } | undefined
      if (!t || t.owner_id !== userId) throw new HttpError(400, 'Unknown topic')
      out.topic_id = idVal
    }
  }

  return out
}

/** GET /api/questions?search=&type=&difficulty=&status=&limit=&offset= */
questionsRoutes.get('/', (c) => {
  const userId = c.get('userId')
  const q = c.req.query()
  const clauses: string[] = ['owner_id = ?']
  const params: (string | number)[] = [userId]

  if (q.search && q.search.trim()) {
    clauses.push('(text LIKE ? ESCAPE \'\\\' OR answer LIKE ? ESCAPE \'\\\')')
    const needle = `%${likeEscape(q.search.trim())}%`
    params.push(needle, needle)
  }
  if (q.type && (QUESTION_TYPES as readonly string[]).includes(q.type)) {
    clauses.push('type = ?')
    params.push(q.type)
  }
  if (q.difficulty && (DIFFICULTIES as readonly string[]).includes(q.difficulty)) {
    clauses.push('difficulty = ?')
    params.push(q.difficulty)
  }
  if (q.status && (STATUSES as readonly string[]).includes(q.status)) {
    clauses.push('status = ?')
    params.push(q.status)
  }
  if (q.subject && q.subject.trim()) {
    clauses.push('subject LIKE ?')
    params.push(`%${likeEscape(q.search?.trim() ?? q.subject.trim())}%`)
  }
  if (q.bookId && q.bookId.trim()) {
    const bookId = Number(q.bookId)
    if (!Number.isInteger(bookId)) throw new HttpError(400, 'bookId must be an integer')
    clauses.push('book_id = ?')
    params.push(bookId)
  }

  const limitRaw = Number(q.limit ?? 50)
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 && limitRaw <= 200 ? limitRaw : 50
  const offsetRaw = Number(q.offset ?? 0)
  const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0

  const where = `WHERE ${clauses.join(' AND ')}`
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM questions ${where}`).get(...params) as { n: number }).n
  const rows = db
    .prepare(`SELECT * FROM questions ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as QuestionRow[]

  return c.json({ total, items: rows.map(serialize) })
})

/** POST /api/questions */
questionsRoutes.post('/', async (c) => {
  const userId = c.get('userId')
  const body = asObject(await c.req.json().catch(() => null))
  const cols = normalizeQuestion(body, userId)
  if (!cols.type || !cols.text || cols.marks === undefined || !cols.difficulty) {
    throw new HttpError(400, 'type, text, marks and difficulty are required')
  }
  const r = db
    .prepare(
      `INSERT INTO questions
        (owner_id, type, text, options_json, answer, explanation, marks, difficulty,
         board, class_level, subject, chapter_id, topic_id, book_id, source_ref, origin, status, tags_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
    )
    .run(
      userId, cols.type, cols.text, cols.options_json ?? null, cols.answer ?? null, cols.explanation ?? null,
      cols.marks, cols.difficulty, cols.board ?? null, cols.class_level ?? null, cols.subject ?? null,
      cols.chapter_id ?? null, cols.topic_id ?? null, cols.book_id ?? null,
      cols.source_ref ?? null, cols.status ?? 'draft', cols.tags_json ?? null,
    )
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(Number(r.lastInsertRowid)) as unknown as QuestionRow
  return c.json({ question: serialize(row) }, 201)
})

/** GET /api/questions/:id */
questionsRoutes.get('/:id', (c) => {
  const userId = c.get('userId')
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(Number(c.req.param('id'))) as QuestionRow | undefined
  if (!row || row.owner_id !== userId) throw new HttpError(404, 'Question not found')
  return c.json({ question: serialize(row) })
})

/** PATCH /api/questions/:id — partial update; approval workflow lives here. */
questionsRoutes.patch('/:id', async (c) => {
  const userId = c.get('userId')
  const id = Number(c.req.param('id'))
  const existing = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as unknown as QuestionRow | undefined
  if (!existing || existing.owner_id !== userId) throw new HttpError(404, 'Question not found')
  assertNotInFinalPaper(id, userId)

  const body = asObject(await c.req.json().catch(() => null))
  const cols = normalizeQuestion(body, userId, { partial: true })

  const entries = Object.entries(cols).filter(([, v]) => v !== undefined)
  if (entries.length === 0) throw new HttpError(400, 'Nothing to update')

  const setSql = entries.map(([k]) => `${k} = ?`).join(', ')
  const values = entries.map(([, v]) => v)
  db.prepare(`UPDATE questions SET ${setSql}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(
    ...values, id,
  )

  // If approved now and has a source ref, mark verified for AI questions.
  const finalStatus = cols.status ?? existing.status
  if (finalStatus === 'approved') {
    const sourceRef = cols.source_ref !== undefined ? cols.source_ref : existing.source_ref
    if (sourceRef) db.prepare('UPDATE questions SET verified = 1 WHERE id = ?').run(id)
  }

  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as unknown as QuestionRow
  return c.json({ question: serialize(row) })
})

/** DELETE /api/questions/:id */
questionsRoutes.delete('/:id', (c) => {
  const userId = c.get('userId')
  const id = Number(c.req.param('id'))
  const row = db.prepare('SELECT owner_id FROM questions WHERE id = ?').get(id) as { owner_id: number } | undefined
  if (!row) throw new HttpError(404, 'Question not found')
  if (row.owner_id !== userId) throw new HttpError(403, 'This question belongs to another account')
  assertNotInFinalPaper(id, userId)
  db.prepare('DELETE FROM questions WHERE id = ?').run(id)
  return c.json({ ok: true })
})
