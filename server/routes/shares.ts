/**
 * Paper sharing with student accounts.
 *
 * Only a paper's owner can list, add, or remove shares. Students are real
 * accounts (role = 'student') created through normal sign-up. Sharing is
 * idempotent: re-sharing does not duplicate rows, and the response always
 * reflects the current share list.
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError, asObject } from '../lib/validate.ts'

interface PaperRow {
  id: number
  owner_id: number
  title: string
  status: string
}

interface ShareRow {
  student_id: number
  name: string
  email: string
  institution: string | null
  created_at: string
}

export const sharesRoutes = new Hono<{ Variables: { userId: number; role: 'teacher' | 'student' } }>()

sharesRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  c.set('userId', user.id)
  c.set('role', user.role)
  await next()
})

function requireOwnedPaper(userId: number, paperId: number): PaperRow {
  if (!Number.isInteger(paperId)) throw new HttpError(404, 'Paper not found')
  const paper = db
    .prepare('SELECT id, owner_id, title, status FROM papers WHERE id = ?')
    .get(paperId) as PaperRow | undefined
  if (!paper) throw new HttpError(404, 'Paper not found')
  if (paper.owner_id !== userId) throw new HttpError(403, 'This paper belongs to another account')
  return paper
}

function listShares(paperId: number): ShareRow[] {
  return db
    .prepare(
      `SELECT s.student_id, u.name, u.email, u.institution, s.created_at
       FROM shares s JOIN users u ON u.id = s.student_id
       WHERE s.paper_id = ?
       ORDER BY u.name COLLATE NOCASE, u.email COLLATE NOCASE`,
    )
    .all(paperId) as unknown as ShareRow[]
}

function serializeShares(paperId: number) {
  return listShares(paperId).map((row) => ({
    studentId: row.student_id,
    name: row.name,
    email: row.email,
    institution: row.institution,
    sharedAt: row.created_at,
  }))
}

function audit(userId: number, action: string, paperId: number, studentId: number): void {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    userId,
    action,
    'paper',
    JSON.stringify({ paperId, studentId }),
  )
}

/** GET /api/students — student accounts available for sharing (teacher only). */
sharesRoutes.get('/students', (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')

  const students = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.institution,
              (SELECT COUNT(*) FROM shares s
               JOIN papers p ON p.id = s.paper_id
               WHERE s.student_id = u.id AND p.owner_id = ?) AS shared_count
       FROM users u
       WHERE u.role = 'student'
       ORDER BY u.name COLLATE NOCASE, u.email COLLATE NOCASE
       LIMIT 1000`,
    )
    .all(userId) as unknown as {
    id: number
    name: string
    email: string
    institution: string | null
    shared_count: number
  }[]

  return c.json({
    students: students.map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      institution: s.institution,
      sharedCount: Number(s.shared_count),
    })),
  })
})

/** GET /api/papers/:id/shares — who can currently read this paper. */
sharesRoutes.get('/papers/:id/shares', (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const paperId = Number(c.req.param('id'))
  requireOwnedPaper(userId, paperId)
  return c.json({ shares: serializeShares(paperId) })
})

/** POST /api/papers/:id/shares — share with one student. Idempotent. */
sharesRoutes.post('/papers/:id/shares', async (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const paperId = Number(c.req.param('id'))
  requireOwnedPaper(userId, paperId)

  const body = asObject(await c.req.json().catch(() => null))
  const studentId = Number(body.studentId)
  if (!Number.isInteger(studentId)) throw new HttpError(400, 'studentId is required')

  const student = db
    .prepare("SELECT id, role FROM users WHERE id = ?")
    .get(studentId) as { id: number; role: string } | undefined
  if (!student) throw new HttpError(400, 'Unknown student account')
  if (student.role !== 'student') {
    throw new HttpError(400, 'Papers can only be shared with student accounts')
  }

  const existing = db
    .prepare('SELECT id FROM shares WHERE paper_id = ? AND student_id = ?')
    .get(paperId, studentId) as { id: number } | undefined
  if (!existing) {
    db.prepare('INSERT INTO shares (paper_id, student_id, shared_by) VALUES (?, ?, ?)').run(
      paperId,
      studentId,
      userId,
    )
    audit(userId, 'paper.share', paperId, studentId)
  }

  return c.json({ shares: serializeShares(paperId), created: !existing }, existing ? 200 : 201)
})

/** DELETE /api/papers/:id/shares/:studentId — revoke access. */
sharesRoutes.delete('/papers/:id/shares/:studentId', (c) => {
  const userId = c.get('userId')
  if (c.get('role') !== 'teacher') throw new HttpError(403, 'Teacher account required')
  const paperId = Number(c.req.param('id'))
  requireOwnedPaper(userId, paperId)

  const studentId = Number(c.req.param('studentId'))
  if (!Number.isInteger(studentId)) throw new HttpError(404, 'Share not found')
  const existing = db
    .prepare('SELECT id FROM shares WHERE paper_id = ? AND student_id = ?')
    .get(paperId, studentId) as { id: number } | undefined
  if (!existing) throw new HttpError(404, 'This paper is not shared with that student')

  db.prepare('DELETE FROM shares WHERE paper_id = ? AND student_id = ?').run(paperId, studentId)
  audit(userId, 'paper.unshare', paperId, studentId)
  return c.json({ shares: serializeShares(paperId) })
})
