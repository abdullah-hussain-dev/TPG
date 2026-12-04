import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError } from '../lib/validate.ts'

export const statsRoutes = new Hono()

interface PaperRow {
  id: number
  title: string
  status: string
  created_at: string
  config_json: string | null
  total_marks?: number
}

/** GET /api/stats — real counts for the dashboard. Never synthesizes data. */
statsRoutes.get('/', (c) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')

  const count = (sql: string): number =>
    (db.prepare(sql).get(user.id) as { n: number }).n

  const recent = (own: boolean): unknown[] => {
    const totalSql = `(SELECT COALESCE(SUM(COALESCE(pq.marks_override, q.marks, 0)), 0)
                       FROM paper_sections ps
                       JOIN paper_questions pq ON pq.section_id = ps.id
                       LEFT JOIN questions q ON q.id = pq.question_id
                       WHERE ps.paper_id = p.id) AS total_marks`
    const rows = own
      ? (db
          .prepare(
            `SELECT p.id, p.title, p.status, p.created_at, p.config_json, ${totalSql}
             FROM papers p WHERE p.owner_id = ? ORDER BY p.updated_at DESC LIMIT 5`,
          )
          .all(user.id) as unknown as PaperRow[])
      : (db
          .prepare(
            `SELECT p.id, p.title, p.status, p.created_at, p.config_json, ${totalSql}
             FROM papers p JOIN shares sh ON sh.paper_id = p.id
             WHERE sh.student_id = ? ORDER BY p.updated_at DESC LIMIT 5`,
          )
          .all(user.id) as unknown as PaperRow[])
    return rows.map((p) => {
      let marks: number | null = null
      if (typeof p.total_marks === 'number') marks = p.total_marks
      else {
        try {
          const cfg = p.config_json ? (JSON.parse(p.config_json) as { totalMarks?: number }) : null
          if (cfg && typeof cfg.totalMarks === 'number') marks = cfg.totalMarks
        } catch {
          marks = null
        }
      }
      return { id: p.id, title: p.title, status: p.status, createdAt: p.created_at, totalMarks: marks }
    })
  }

  if (user.role === 'student') {
    return c.json({
      counts: {
        papers: count('SELECT COUNT(*) AS n FROM shares WHERE student_id = ?'),
        questions: 0,
        books: 0,
        approvedQuestions: 0,
      },
      recentPapers: recent(false),
    })
  }

  return c.json({
    counts: {
      papers: count('SELECT COUNT(*) AS n FROM papers WHERE owner_id = ?'),
      questions: count('SELECT COUNT(*) AS n FROM questions WHERE owner_id = ?'),
      books: count('SELECT COUNT(*) AS n FROM books WHERE owner_id = ?'),
      approvedQuestions: count("SELECT COUNT(*) AS n FROM questions WHERE owner_id = ? AND status = 'approved'"),
    },
    recentPapers: recent(true),
  })
})
