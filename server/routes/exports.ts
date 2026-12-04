/**
 * Paper export endpoints: PDF and DOCX.
 *
 * Access mirrors paper reads: the owner, or a student the paper is shared
 * with. Answers are only ever included for the owner, and only when the owner
 * explicitly asks for them (`?answers=1`).
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser, type SessionUser } from '../lib/session.ts'
import { HttpError } from '../lib/validate.ts'
import { buildDocx, buildPdf, type ExportPaper } from '../lib/paperExport.ts'
import { loadPaper, type PaperRow } from './papers.ts'

export const exportsRoutes = new Hono<{ Variables: { userId: number; role: 'teacher' | 'student' } }>()

exportsRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  c.set('userId', user.id)
  c.set('role', user.role)
  await next()
})

function accessiblePaper(user: SessionUser, paperId: number): PaperRow {
  if (!Number.isInteger(paperId)) throw new HttpError(404, 'Paper not found')
  const paper = db.prepare('SELECT * FROM papers WHERE id = ?').get(paperId) as PaperRow | undefined
  if (!paper) throw new HttpError(404, 'Paper not found')

  if (user.role === 'teacher') {
    if (paper.owner_id !== user.id) throw new HttpError(404, 'Paper not found')
    return paper
  }

  const shared = db
    .prepare('SELECT 1 FROM shares WHERE paper_id = ? AND student_id = ?')
    .get(paperId, user.id)
  if (!shared) throw new HttpError(404, 'Paper not found')
  return paper
}

function safeTitle(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'paper'
  )
}

function contentDisposition(title: string, extension: string): string {
  const name = safeTitle(title)
  const ascii = name.replace(/[^\x20-\x7e]/g, '').trim() || 'paper'
  return `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encodeURIComponent(name)}.${extension}`
}

function mapPaper(
  loaded: ReturnType<typeof loadPaper>,
  meta: { teacherName: string; institution: string | null; includeAnswers: boolean },
): ExportPaper {
  let number = 0
  return {
    title: loaded.title,
    subject: loaded.config.subject,
    classLevel: loaded.config.classLevel,
    board: loaded.config.board,
    durationMinutes: loaded.config.durationMinutes,
    instructions: loaded.config.instructions,
    totalMarks: loaded.totalMarks,
    teacherName: meta.teacherName,
    institution: meta.institution,
    includeAnswers: meta.includeAnswers,
    sections: loaded.sections.map((section) => ({
      title: section.title,
      instructions: section.instructions,
      questions: section.questions.map((item) => {
        number += 1
        const q = item.question
        return {
          number,
          text: q?.text ?? 'Question unavailable',
          options: q?.options ?? null,
          marks: item.marks,
          answer: q?.answer ?? null,
          explanation: q?.explanation ?? null,
          sourceRef: q?.sourceRef ?? null,
        }
      }),
    })),
  }
}

function prepare(c: Context, format: 'pdf' | 'docx') {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  const paperId = Number(c.req.param('id'))
  const paper = accessiblePaper(user, paperId)

  const owner = db
    .prepare('SELECT name, institution FROM users WHERE id = ?')
    .get(paper.owner_id) as { name: string; institution: string | null } | undefined

  // Students never get answers, even if they append ?answers=1.
  const includeAnswers = user.role === 'teacher' && c.req.query('answers') === '1'
  const loaded = loadPaper(paper, includeAnswers)
  const data = mapPaper(loaded, {
    teacherName: owner?.name ?? 'Teacher',
    institution: owner?.institution ?? null,
    includeAnswers,
  })

  db.prepare('INSERT INTO audit_log (user_id, action, entity, detail_json) VALUES (?, ?, ?, ?)').run(
    user.id,
    'paper.export',
    'paper',
    JSON.stringify({ paperId, format, includeAnswers }),
  )

  return { data, paperId, title: paper.title }
}

exportsRoutes.get('/:id/export.pdf', async (c) => {
  const { data, paperId, title } = prepare(c, 'pdf')
  const buffer = await buildPdf(data)
  return c.body(new Uint8Array(buffer), 200, {
    'content-type': 'application/pdf',
    'content-disposition': contentDisposition(title, 'pdf'),
    'cache-control': 'no-store',
    'x-tpg-paper': String(paperId),
  })
})

exportsRoutes.get('/:id/export.docx', async (c) => {
  const { data, paperId, title } = prepare(c, 'docx')
  const buffer = await buildDocx(data)
  return c.body(new Uint8Array(buffer), 200, {
    'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'content-disposition': contentDisposition(title, 'docx'),
    'cache-control': 'no-store',
    'x-tpg-paper': String(paperId),
  })
})
