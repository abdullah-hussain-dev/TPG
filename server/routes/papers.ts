/**
 * Paper generation and editing.
 *
 * A paper is built from a blueprint: an ordered list of sections, each asking
 * for N approved questions of given types and difficulty. Selection is
 * deterministic and never invents content: only approved questions from the
 * teacher's own bank are eligible, and shortages are reported instead of
 * silently filled.
 *
 * Teachers can then adjust marks, add approved questions, remove items, and
 * finalize. Finalized papers are read-only until reopened. Students can read
 * papers explicitly shared with them (answers are omitted).
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import {
  HttpError,
  asObject,
  assertOneOf,
  assertOptionalString,
  assertString,
} from '../lib/validate.ts'
import { QUESTION_TYPES } from './questions.ts'

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
type Difficulty = (typeof DIFFICULTIES)[number]
const SECTION_DIFFICULTIES = [...DIFFICULTIES, 'mixed'] as const

export const papersRoutes = new Hono<{ Variables: { userId: number; role: 'teacher' | 'student' } }>()

papersRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  c.set('userId', user.id)
  c.set('role', user.role)
  await next()
})

// ---------------- Types ----------------

interface SectionInput {
  title: string
  instructions: string | null
  types: string[]
  count: number
  marks: number | null
  difficulty: Difficulty | 'mixed'
}

interface PaperConfig {
  subject: string | null
  classLevel: string | null
  board: string | null
  durationMinutes: number | null
  instructions: string | null
  bookId: number | null
  totalMarks: number
  requested: { title: string; count: number }[]
  warnings: string[]
}

export interface PaperRow {
  id: number
  owner_id: number
  title: string
  blueprint_id: number | null
  config_json: string | null
  status: string
  created_at: string
  updated_at: string
}

interface SectionRow {
  id: number
  paper_id: number
  position: number
  title: string
  instructions: string | null
}

interface ItemRow {
  item_id: number
  position: number
  marks_override: number | null
  q_id: number | null
  q_type: string | null
  q_text: string | null
  q_options_json: string | null
  q_answer: string | null
  q_explanation: string | null
  q_marks: number | null
  q_difficulty: string | null
  q_source_ref: string | null
  q_status: string | null
  q_verified: number | null
  q_origin: string | null
  q_generation_method: string | null
}

interface Candidate {
  id: number
  type: string
  text: string
  options_json: string | null
  answer: string | null
  explanation: string | null
  marks: number
  difficulty: string
  source_ref: string | null
  status: string
  verified: number
  origin: string
  generation_method: string | null
  chapter_id: number | null
}

// ---------------- Helpers ----------------

function parseConfig(raw: string | null): PaperConfig {
  const fallback: PaperConfig = {
    subject: null,
    classLevel: null,
    board: null,
    durationMinutes: null,
    instructions: null,
    bookId: null,
    totalMarks: 0,
    requested: [],
    warnings: [],
  }
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw) as Partial<PaperConfig>
    return {
      subject: typeof parsed.subject === 'string' ? parsed.subject : null,
      classLevel: typeof parsed.classLevel === 'string' ? parsed.classLevel : null,
      board: typeof parsed.board === 'string' ? parsed.board : null,
      durationMinutes: typeof parsed.durationMinutes === 'number' ? parsed.durationMinutes : null,
      instructions: typeof parsed.instructions === 'string' ? parsed.instructions : null,
      bookId: typeof parsed.bookId === 'number' ? parsed.bookId : null,
      totalMarks: typeof parsed.totalMarks === 'number' ? parsed.totalMarks : 0,
      requested: Array.isArray(parsed.requested)
        ? parsed.requested
            .filter(
              (r): r is { title: string; count: number } =>
                Boolean(r) &&
                typeof r === 'object' &&
                typeof (r as { title?: unknown }).title === 'string' &&
                typeof (r as { count?: unknown }).count === 'number',
            )
            .map((r) => ({ title: r.title, count: r.count }))
        : [],
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((w) => typeof w === 'string') : [],
    }
  } catch {
    return fallback
  }
}

function itemMarks(item: { marks_override: number | null; q_marks: number | null }): number {
  return item.marks_override ?? item.q_marks ?? 0
}

/** Recalculate and persist the paper's total marks. Returns the new total. */
function recomputeTotal(paperId: number): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(pq.marks_override, q.marks, 0)), 0) AS total
       FROM paper_questions pq
       JOIN paper_sections ps ON ps.id = pq.section_id
       LEFT JOIN questions q ON q.id = pq.question_id
       WHERE ps.paper_id = ?`,
    )
    .get(paperId) as { total: number }
  const total = Number(row.total)
  const paper = db.prepare('SELECT config_json FROM papers WHERE id = ?').get(paperId) as
    | { config_json: string | null }
    | undefined
  if (paper) {
    const cfg = parseConfig(paper.config_json)
    cfg.totalMarks = total
    db.prepare("UPDATE papers SET config_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(
      JSON.stringify(cfg),
      paperId,
    )
  }
  return total
}

/** Teacher owns the paper. Students never reach this helper. */
function requireOwnedPaper(userId: number, paperId: number): PaperRow {
  const paper = db.prepare('SELECT * FROM papers WHERE id = ?').get(paperId) as PaperRow | undefined
  if (!paper) throw new HttpError(404, 'Paper not found')
  if (paper.owner_id !== userId) throw new HttpError(403, 'This paper belongs to another account')
  return paper
}

function isSharedWith(paperId: number, studentId: number): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM shares WHERE paper_id = ? AND student_id = ?').get(paperId, studentId),
  )
}

function sectionBelongs(sectionId: number, paperId: number): SectionRow {
  const section = db
    .prepare('SELECT * FROM paper_sections WHERE id = ? AND paper_id = ?')
    .get(sectionId, paperId) as SectionRow | undefined
  if (!section) throw new HttpError(400, 'Unknown section for this paper')
  return section
}

function questionInPaper(paperId: number, questionId: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM paper_questions pq
         JOIN paper_sections ps ON ps.id = pq.section_id
         WHERE ps.paper_id = ? AND pq.question_id = ?`,
      )
      .get(paperId, questionId),
  )
}

function approvedQuestion(userId: number, questionId: number): void {
  const q = db
    .prepare('SELECT owner_id, status FROM questions WHERE id = ?')
    .get(questionId) as { owner_id: number; status: string } | undefined
  if (!q || q.owner_id !== userId) throw new HttpError(400, 'Unknown question')
  if (q.status !== 'approved') {
    throw new HttpError(400, 'Only approved questions can be added to a paper. Approve it in the question bank first.')
  }
}

// ---------------- Blueprint validation ----------------

function validateSections(raw: unknown): SectionInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, 'At least one section is required')
  }
  if (raw.length > 8) throw new HttpError(400, 'At most 8 sections are supported')

  let totalRequested = 0
  const sections = raw.map((entry, index) => {
    const s = asObject(entry)
    const title = assertString(s.title, `sections[${index}].title`, { max: 120 })
    const instructions = assertOptionalString(s.instructions, `sections[${index}].instructions`, 500)

    const rawTypes = Array.isArray(s.types) ? s.types : []
    const types = [
      ...new Set(
        rawTypes
          .filter((t): t is string => typeof t === 'string')
          .filter((t) => (QUESTION_TYPES as readonly string[]).includes(t)),
      ),
    ]
    if (types.length === 0) {
      throw new HttpError(400, `sections[${index}].types must include at least one valid question type`)
    }

    const count = Number(s.count)
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      throw new HttpError(400, `sections[${index}].count must be an integer between 1 and 50`)
    }
    totalRequested += count

    let marks: number | null = null
    if (s.marks !== undefined && s.marks !== null && s.marks !== '') {
      const m = Number(s.marks)
      if (!Number.isInteger(m) || m < 1 || m > 100) {
        throw new HttpError(400, `sections[${index}].marks must be an integer between 1 and 100`)
      }
      marks = m
    }

    const difficulty = assertOneOf(
      s.difficulty ?? 'mixed',
      `sections[${index}].difficulty`,
      SECTION_DIFFICULTIES,
    ) as Difficulty | 'mixed'

    return { title, instructions, types, count, marks, difficulty }
  })

  if (totalRequested > 100) {
    throw new HttpError(400, 'A paper can request at most 100 questions')
  }
  return sections
}

// ---------------- Serialization ----------------

function serializeItem(row: ItemRow, includeAnswers: boolean) {
  return {
    id: row.item_id,
    position: row.position,
    marks: itemMarks(row),
    marksOverride: row.marks_override,
    question: row.q_id
      ? {
          id: row.q_id,
          type: row.q_type,
          text: row.q_text,
          options: row.q_options_json ? (JSON.parse(row.q_options_json) as string[]) : null,
          answer: includeAnswers ? row.q_answer : null,
          explanation: includeAnswers ? row.q_explanation : null,
          marks: row.q_marks,
          difficulty: row.q_difficulty,
          sourceRef: row.q_source_ref,
          status: row.q_status === 'approved' ? 'approved' : row.q_status,
          verified: row.q_verified === 1,
          origin: row.q_origin,
          generationMethod: row.q_generation_method,
        }
      : null,
    missing: row.q_id === null,
  }
}

export function loadPaper(paper: PaperRow, includeAnswers: boolean) {
  const config = parseConfig(paper.config_json)
  const sections = db
    .prepare('SELECT * FROM paper_sections WHERE paper_id = ? ORDER BY position, id')
    .all(paper.id) as unknown as SectionRow[]

  const itemStmt = db.prepare(
    `SELECT pq.id AS item_id, pq.position, pq.marks_override,
            q.id AS q_id, q.type AS q_type, q.text AS q_text, q.options_json AS q_options_json,
            q.answer AS q_answer, q.explanation AS q_explanation, q.marks AS q_marks,
            q.difficulty AS q_difficulty, q.source_ref AS q_source_ref, q.status AS q_status,
            q.verified AS q_verified, q.origin AS q_origin, q.generation_method AS q_generation_method
     FROM paper_questions pq
     LEFT JOIN questions q ON q.id = pq.question_id
     WHERE pq.section_id = ?
     ORDER BY pq.position, pq.id`,
  )

  let totalMarks = 0
  let questionCount = 0
  let unapproved = 0
  const serializedSections = sections.map((section) => {
    const rows = itemStmt.all(section.id) as unknown as ItemRow[]
    const questions = rows.map((r) => {
      totalMarks += itemMarks(r)
      questionCount += 1
      if (r.q_status !== 'approved') unapproved += 1
      return serializeItem(r, includeAnswers)
    })
    return {
      id: section.id,
      position: section.position,
      title: section.title,
      instructions: section.instructions,
      questions,
    }
  })

  // Always derive shortages from current contents, so fixing one section does
  // not hide an unmet request in another (or claim a fixed section is short).
  config.totalMarks = totalMarks
  config.warnings = config.requested.flatMap((req, index) => {
    const actual = serializedSections[index]?.questions.length ?? 0
    return actual < req.count
      ? [`“${req.title}”: ${actual} of ${req.count} requested questions selected. Approve more questions or add them manually.`]
      : []
  })

  // Share counts are only meaningful to the owner; students should not learn
  // how many classmates a paper was shared with.
  const sharedCount = includeAnswers
    ? Number(
        (db.prepare('SELECT COUNT(*) AS n FROM shares WHERE paper_id = ?').get(paper.id) as { n: number }).n,
      )
    : null

  return {
    id: paper.id,
    title: paper.title,
    status: paper.status,
    config,
    totalMarks,
    questionCount,
    unapproved,
    sharedCount,
    sections: serializedSections,
    createdAt: paper.created_at,
    updatedAt: paper.updated_at,
  }
}

// ---------------- Routes ----------------

/** GET /api/papers — teacher: own papers. Student: papers explicitly shared. */
papersRoutes.get('/', (c) => {
  const userId = c.get('userId')
  const role = c.get('role')

  const rows = role === 'teacher'
    ? (db
        .prepare(
          `SELECT p.*, u.name AS owner_name,
                  (SELECT COUNT(*) FROM paper_sections ps
                   JOIN paper_questions pq ON pq.section_id = ps.id
                   WHERE ps.paper_id = p.id) AS question_count,
                  (SELECT COALESCE(SUM(COALESCE(pq.marks_override, q.marks, 0)), 0)
                   FROM paper_sections ps
                   JOIN paper_questions pq ON pq.section_id = ps.id
                   LEFT JOIN questions q ON q.id = pq.question_id
                   WHERE ps.paper_id = p.id) AS total_marks,
                  (SELECT COUNT(*) FROM shares shc WHERE shc.paper_id = p.id) AS share_count
           FROM papers p JOIN users u ON u.id = p.owner_id
           WHERE p.owner_id = ?
           ORDER BY p.updated_at DESC`,
        )
        .all(userId) as unknown as (PaperRow & { owner_name: string; question_count: number; total_marks: number; share_count: number })[])
    : (db
        .prepare(
          `SELECT p.*, u.name AS owner_name,
                  (SELECT COUNT(*) FROM paper_sections ps
                   JOIN paper_questions pq ON pq.section_id = ps.id
                   WHERE ps.paper_id = p.id) AS question_count,
                  (SELECT COALESCE(SUM(COALESCE(pq.marks_override, q.marks, 0)), 0)
                   FROM paper_sections ps
                   JOIN paper_questions pq ON pq.section_id = ps.id
                   LEFT JOIN questions q ON q.id = pq.question_id
                   WHERE ps.paper_id = p.id) AS total_marks,
                  (SELECT COUNT(*) FROM shares shc WHERE shc.paper_id = p.id) AS share_count
           FROM papers p
           JOIN users u ON u.id = p.owner_id
           JOIN shares sh ON sh.paper_id = p.id AND sh.student_id = ?
           ORDER BY p.updated_at DESC`,
        )
        .all(userId) as unknown as (PaperRow & { owner_name: string; question_count: number; total_marks: number; share_count: number })[])

  const papers = rows.map((p) => {
    const cfg = parseConfig(p.config_json)
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      subject: cfg.subject,
      classLevel: cfg.classLevel,
      board: cfg.board,
      durationMinutes: cfg.durationMinutes,
      questionCount: Number(p.question_count),
      totalMarks: Number(p.total_marks),
      shareCount: role === 'teacher' ? Number(p.share_count) : null,
      ownerName: p.owner_name,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    }
  })

  return c.json({ papers })
})

/** POST /api/papers — validate blueprint, select approved questions, persist. */
papersRoutes.post('/', async (c) => {
  const userId = c.get('userId')
  const role = c.get('role')
  if (role !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const body = asObject(await c.req.json().catch(() => null))

  const title = assertString(body.title, 'title', { min: 3, max: 200 })
  const subject = assertOptionalString(body.subject, 'subject', 100)
  const classLevel = assertOptionalString(body.classLevel, 'classLevel', 50)
  const board = assertOptionalString(body.board, 'board', 100)
  const instructions = assertOptionalString(body.instructions, 'instructions', 3000)

  let durationMinutes: number | null = null
  if (body.durationMinutes !== undefined && body.durationMinutes !== null && body.durationMinutes !== '') {
    const d = Number(body.durationMinutes)
    if (!Number.isInteger(d) || d < 10 || d > 600) {
      throw new HttpError(400, 'durationMinutes must be an integer between 10 and 600')
    }
    durationMinutes = d
  }

  let bookId: number | null = null
  if (body.bookId !== undefined && body.bookId !== null && body.bookId !== '') {
    const b = Number(body.bookId)
    if (!Number.isInteger(b)) throw new HttpError(400, 'bookId must be an integer')
    const book = db.prepare('SELECT owner_id FROM books WHERE id = ?').get(b) as { owner_id: number } | undefined
    if (!book || book.owner_id !== userId) throw new HttpError(400, 'Unknown book')
    bookId = b
  }

  const sections = validateSections(body.sections)

  // Candidate pool: approved questions only, optionally scoped to one book.
  const candidates = (
    bookId === null
      ? (db
          .prepare(
            `SELECT id, type, text, options_json, answer, explanation, marks, difficulty,
                    source_ref, status, verified, origin, generation_method, chapter_id
             FROM questions
             WHERE owner_id = ? AND status = 'approved'
             ORDER BY chapter_id IS NULL, chapter_id, id`,
          )
          .all(userId) as unknown as Candidate[])
      : (db
          .prepare(
            `SELECT id, type, text, options_json, answer, explanation, marks, difficulty,
                    source_ref, status, verified, origin, generation_method, chapter_id
             FROM questions
             WHERE owner_id = ? AND status = 'approved' AND book_id = ?
             ORDER BY chapter_id IS NULL, chapter_id, id`,
          )
          .all(userId, bookId) as unknown as Candidate[])
  )

  const used = new Set<number>()
  const chosen: { section: SectionInput; questions: Candidate[] }[] = []

  for (const section of sections) {
    const pool = candidates.filter(
      (q) =>
        !used.has(q.id) &&
        section.types.includes(q.type) &&
        (section.difficulty === 'mixed' || q.difficulty === section.difficulty),
    )
    // Prefer questions whose marks already match the section, then fill the rest.
    const preferred = section.marks === null ? pool : pool.filter((q) => q.marks === section.marks)
    const rest = section.marks === null ? [] : pool.filter((q) => q.marks !== section.marks)
    const picked = [...preferred, ...rest].slice(0, section.count)
    picked.forEach((q) => used.add(q.id))
    chosen.push({ section, questions: picked })
  }

  const totalSelected = chosen.reduce((n, s) => n + s.questions.length, 0)
  if (totalSelected === 0) {
    throw new HttpError(
      400,
      'No approved questions matched this blueprint. Approve questions in the question bank or broaden the section filters.',
    )
  }

  const config: PaperConfig = {
    subject,
    classLevel,
    board,
    durationMinutes,
    instructions,
    bookId,
    totalMarks: 0,
    requested: sections.map((s) => ({ title: s.title, count: s.count })),
    warnings: [],
  }

  let paperId = 0
  try {
    db.exec('BEGIN')
    const bp = db
      .prepare(
        `INSERT INTO blueprints (owner_id, title, config_json, sections_json, marks_total, validated)
         VALUES (?, ?, ?, ?, 0, 1)`,
      )
      .run(userId, title, JSON.stringify(config), JSON.stringify(sections))
    const blueprintId = Number(bp.lastInsertRowid)

    const paper = db
      .prepare('INSERT INTO papers (owner_id, title, blueprint_id, config_json, status) VALUES (?, ?, ?, ?, \'draft\')')
      .run(userId, title, blueprintId, JSON.stringify(config))
    paperId = Number(paper.lastInsertRowid)

    const insertSection = db.prepare(
      'INSERT INTO paper_sections (paper_id, position, title, instructions) VALUES (?, ?, ?, ?)',
    )
    const insertItem = db.prepare(
      'INSERT INTO paper_questions (section_id, question_id, position, marks_override) VALUES (?, ?, ?, ?)',
    )

    let totalMarks = 0
    chosen.forEach(({ section, questions }, sIndex) => {
      const s = insertSection.run(paperId, sIndex + 1, section.title, section.instructions)
      const sectionId = Number(s.lastInsertRowid)
      questions.forEach((q, qIndex) => {
        const override = section.marks !== null && section.marks !== q.marks ? section.marks : null
        insertItem.run(sectionId, q.id, qIndex + 1, override)
        totalMarks += override ?? q.marks
      })
    })

    config.totalMarks = totalMarks
    db.prepare('UPDATE papers SET config_json = ? WHERE id = ?').run(JSON.stringify(config), paperId)
    db.prepare('UPDATE blueprints SET marks_total = ? WHERE id = ?').run(totalMarks, blueprintId)

    db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
      userId,
      'paper.create',
      'paper',
      JSON.stringify({ paperId, sections: sections.length, requested: sections.reduce((n, s) => n + s.count, 0), selected: totalSelected }),
    )
    db.exec('COMMIT')
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* not in a transaction */
    }
    throw err
  }

  const paper = db.prepare('SELECT * FROM papers WHERE id = ?').get(paperId) as unknown as PaperRow
  const loaded = loadPaper(paper, true)
  return c.json({ paper: loaded, warnings: loaded.config.warnings }, 201)
})

/** GET /api/papers/:id — teacher owner or a student the paper is shared with. */
papersRoutes.get('/:id', (c) => {
  const userId = c.get('userId')
  const role = c.get('role')
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) throw new HttpError(404, 'Paper not found')

  const paper = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as PaperRow | undefined
  if (!paper) throw new HttpError(404, 'Paper not found')

  if (role === 'teacher') {
    if (paper.owner_id !== userId) throw new HttpError(404, 'Paper not found')
    return c.json({ paper: loadPaper(paper, true) })
  }

  if (!isSharedWith(id, userId)) throw new HttpError(404, 'Paper not found')
  return c.json({ paper: loadPaper(paper, false) })
})

/** PATCH /api/papers/:id — title and draft/final status. */
papersRoutes.patch('/:id', async (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const id = Number(c.req.param('id'))
  const paper = requireOwnedPaper(userId, id)
  const body = asObject(await c.req.json().catch(() => null))

  let title: string | null = null
  if (body.title !== undefined) title = assertString(body.title, 'title', { min: 3, max: 200 })

  let status: string | null = null
  if (body.status !== undefined) {
    status = assertOneOf(body.status, 'status', ['draft', 'final'])
    if (status === 'final' && paper.status !== 'final') {
      const items = db
        .prepare(
          `SELECT q.status, q.id
           FROM paper_questions pq
           JOIN paper_sections ps ON ps.id = pq.section_id
           LEFT JOIN questions q ON q.id = pq.question_id
           WHERE ps.paper_id = ?`,
        )
        .all(id) as unknown as { status: string | null; id: number | null }[]
      if (items.length === 0) throw new HttpError(400, 'Add at least one question before finalizing')
      const bad = items.filter((i) => i.status !== 'approved')
      if (bad.length > 0) {
        throw new HttpError(
          400,
          `${bad.length} question(s) in this paper are missing or no longer approved. Remove them or approve them first.`,
        )
      }
    }
    if (status === 'draft' && paper.status === 'final') {
      // Reopening is allowed; edits become possible again.
    }
  }

  const entries: string[] = []
  const values: (string | number)[] = []
  if (title !== null) {
    entries.push('title = ?')
    values.push(title)
  }
  if (status !== null) {
    entries.push('status = ?')
    values.push(status)
  }
  if (entries.length === 0) throw new HttpError(400, 'Nothing to update')

  db.prepare(
    `UPDATE papers SET ${entries.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
  ).run(...values, id)

  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    userId,
    status === 'final' ? 'paper.finalize' : 'paper.update',
    'paper',
    JSON.stringify({ paperId: id, title, status }),
  )

  const updated = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as unknown as PaperRow
  return c.json({ paper: loadPaper(updated, true) })
})

/** DELETE /api/papers/:id */
papersRoutes.delete('/:id', (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const id = Number(c.req.param('id'))
  requireOwnedPaper(userId, id)
  db.prepare('DELETE FROM papers WHERE id = ?').run(id)
  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    userId, 'paper.delete', 'paper', JSON.stringify({ paperId: id }),
  )
  return c.json({ ok: true })
})

/** POST /api/papers/:id/questions — add a specific approved question. */
papersRoutes.post('/:id/questions', async (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const id = Number(c.req.param('id'))
  const paper = requireOwnedPaper(userId, id)
  if (paper.status === 'final') throw new HttpError(409, 'This paper is final. Reopen it before editing.')
  const body = asObject(await c.req.json().catch(() => null))

  const sectionId = Number(body.sectionId)
  if (!Number.isInteger(sectionId)) throw new HttpError(400, 'sectionId is required')
  sectionBelongs(sectionId, id)

  const questionId = Number(body.questionId)
  if (!Number.isInteger(questionId)) throw new HttpError(400, 'questionId is required')
  approvedQuestion(userId, questionId)
  if (questionInPaper(id, questionId)) throw new HttpError(409, 'This question is already in the paper')

  let marksOverride: number | null = null
  if (body.marksOverride !== undefined && body.marksOverride !== null && body.marksOverride !== '') {
    const m = Number(body.marksOverride)
    if (!Number.isInteger(m) || m < 1 || m > 100) {
      throw new HttpError(400, 'marksOverride must be an integer between 1 and 100')
    }
    marksOverride = m
  }

  const pos = db
    .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM paper_questions WHERE section_id = ?')
    .get(sectionId) as { next: number }
  db.prepare(
    'INSERT INTO paper_questions (section_id, question_id, position, marks_override) VALUES (?, ?, ?, ?)',
  ).run(sectionId, questionId, Number(pos.next), marksOverride)

  recomputeTotal(id)

  const updated = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as unknown as PaperRow
  return c.json({ paper: loadPaper(updated, true) }, 201)
})

/** PATCH /api/papers/:id/questions/:itemId — change marks (null restores the question's marks). */
papersRoutes.patch('/:id/questions/:itemId', async (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const id = Number(c.req.param('id'))
  const paper = requireOwnedPaper(userId, id)
  if (paper.status === 'final') throw new HttpError(409, 'This paper is final. Reopen it before editing.')

  const itemId = Number(c.req.param('itemId'))
  const item = db
    .prepare(
      `SELECT pq.id FROM paper_questions pq
       JOIN paper_sections ps ON ps.id = pq.section_id
       WHERE pq.id = ? AND ps.paper_id = ?`,
    )
    .get(itemId, id) as { id: number } | undefined
  if (!item) throw new HttpError(404, 'Paper question not found')

  const body = asObject(await c.req.json().catch(() => null))
  if (!('marksOverride' in body)) throw new HttpError(400, 'marksOverride is required')
  let marksOverride: number | null = null
  if (body.marksOverride !== null && body.marksOverride !== '') {
    const m = Number(body.marksOverride)
    if (!Number.isInteger(m) || m < 1 || m > 100) {
      throw new HttpError(400, 'marksOverride must be an integer between 1 and 100 or null')
    }
    marksOverride = m
  }
  db.prepare('UPDATE paper_questions SET marks_override = ? WHERE id = ?').run(marksOverride, itemId)
  recomputeTotal(id)

  const updated = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as unknown as PaperRow
  return c.json({ paper: loadPaper(updated, true) })
})

/** DELETE /api/papers/:id/questions/:itemId */
papersRoutes.delete('/:id/questions/:itemId', (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const id = Number(c.req.param('id'))
  const paper = requireOwnedPaper(userId, id)
  if (paper.status === 'final') throw new HttpError(409, 'This paper is final. Reopen it before editing.')

  const itemId = Number(c.req.param('itemId'))
  const item = db
    .prepare(
      `SELECT pq.id FROM paper_questions pq
       JOIN paper_sections ps ON ps.id = pq.section_id
       WHERE pq.id = ? AND ps.paper_id = ?`,
    )
    .get(itemId, id) as { id: number } | undefined
  if (!item) throw new HttpError(404, 'Paper question not found')

  db.prepare('DELETE FROM paper_questions WHERE id = ?').run(itemId)
  // Re-sequence remaining items so numbers stay contiguous.
  const sections = db.prepare('SELECT id FROM paper_sections WHERE paper_id = ?').all(id) as unknown as { id: number }[]
  const bump = db.prepare('UPDATE paper_questions SET position = ? WHERE id = ?')
  for (const section of sections) {
    const rows = db
      .prepare('SELECT id FROM paper_questions WHERE section_id = ? ORDER BY position, id')
      .all(section.id) as unknown as { id: number }[]
    rows.forEach((row, index) => bump.run(index + 1, row.id))
  }
  recomputeTotal(id)

  const updated = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as unknown as PaperRow
  return c.json({ paper: loadPaper(updated, true) })
})
