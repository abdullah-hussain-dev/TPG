/**
 * Book management: upload → extract → organize. All endpoints are
 * owner-scoped and validate everything before touching the database.
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError, assertOptionalString, assertString, asObject, assertOneOf } from '../lib/validate.ts'
import { extractPages, hasNoTextLayer, kindFromFilename } from '../services/extract.ts'
import { detectChapters } from '../services/chapters.ts'
import { mkdirSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { logger } from '../lib/logger.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const UPLOAD_DIR = join(__dirname, '..', '..', 'data', 'uploads')
mkdirSync(UPLOAD_DIR, { recursive: true })

const MAX_FILE_BYTES = 150 * 1024 * 1024
const SOURCE_TYPES = ['upload', 'public', 'oer', 'question_bank'] as const

export const booksRoutes = new Hono<{ Variables: { userId: number } }>()

booksRoutes.use('*', async (c, next) => {
  const user = getSessionUser(c)
  if (!user) throw new HttpError(401, 'Not signed in')
  if (user.role !== 'teacher') throw new HttpError(403, 'Teacher account required')
  c.set('userId', user.id)
  await next()
})

interface BookRow {
  id: number
  owner_id: number
  title: string
  board: string | null
  class_level: string | null
  subject: string | null
  source_type: string
  source_attribution: string | null
  file_path: string | null
  status: string
  status_detail: string | null
  created_at: string
}

function getOwnedBook(bookId: number, userId: number): BookRow {
  const row = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId) as BookRow | undefined
  if (!row) throw new HttpError(404, 'Book not found')
  if (row.owner_id !== userId) throw new HttpError(403, 'This book belongs to another account')
  return row
}

function serializeBook(b: BookRow, extra?: { chapter_count: number; chunk_count: number }) {
  return {
    id: b.id,
    title: b.title,
    board: b.board,
    classLevel: b.class_level,
    subject: b.subject,
    sourceType: b.source_type,
    sourceAttribution: b.source_attribution,
    status: b.status,
    statusDetail: b.status_detail,
    createdAt: b.created_at,
    ...(extra ? { chapterCount: extra.chapter_count, chunkCount: extra.chunk_count } : {}),
  }
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').slice(0, 120)
  return cleaned.length > 0 ? cleaned : 'upload'
}

function chunkInsert(): ReturnType<typeof db.prepare> {
  return db.prepare(
    'INSERT INTO chunks (book_id, chapter_id, topic_id, page_start, page_end, text) VALUES (?, ?, ?, ?, ?, ?)',
  )
}

/** Insert one chunk per PDF page; for page-less docs, split on detected headings. */
function insertChunks(
  bookId: number,
  pages: { page: number | null; text: string }[],
  detected: DetectedChapter[],
  chapterIds: Map<number | string, number>,
  kind: string,
): number {
  const insert = chunkInsert()
  let count = 0

  if (kind === 'pdf') {
    let currentChapter: number | null = null
    let detIdx = 0
    for (const p of pages) {
      // Consume headings from earlier pages (running-header dedupe keeps this small).
      while (
        detIdx < detected.length &&
        detected[detIdx].page !== null &&
        (detected[detIdx].page as number) < (p.page as number)
      ) {
        currentChapter = chapterIds.get(detected[detIdx].number ?? detected[detIdx].title) ?? currentChapter
        detIdx++
      }
      // Headings starting on this very page.
      const onThisPage: DetectedChapter[] = []
      while (detIdx < detected.length && detected[detIdx].page === p.page) {
        onThisPage.push(detected[detIdx])
        detIdx++
      }

      if (onThisPage.length === 0) {
        const text = p.text.trim()
        if (text.length > 0) {
          insert.run(bookId, currentChapter, null, p.page, p.page, text)
          count++
        }
        continue
      }

      // One or more chapters start on this page: split the page text at the
      // heading lines so each segment is attributed to the right chapter.
      const segments: { chapterId: number | null; text: string }[] = []
      let buffer: string[] = []
      let bufferChapter = currentChapter
      for (const line of p.text.split('\n')) {
        const hit = onThisPage.find((h) => h.rawLine === line.trim())
        if (hit) {
          if (buffer.some((l) => l.trim().length > 0)) {
            segments.push({ chapterId: bufferChapter, text: buffer.join('\n') })
          }
          buffer = [line]
          bufferChapter = chapterIds.get(hit.number ?? hit.title) ?? null
        } else {
          buffer.push(line)
        }
      }
      if (buffer.some((l) => l.trim().length > 0)) {
        segments.push({ chapterId: bufferChapter, text: buffer.join('\n') })
      }
      for (const seg of segments) {
        const text = seg.text.trim()
        if (text.length > 0) {
          insert.run(bookId, seg.chapterId, null, p.page, p.page, text)
          count++
        }
      }
      currentChapter = bufferChapter
    }
  } else {
    // DOCX/TXT: single text blob — split into sections at heading positions.
    const full = pages.map((p) => p.text).join('\n')
    if (full.trim().length === 0) return 0
    // Re-run detection over the blob using pseudo-pages for section boundaries.
    const sections: { title: string | null; number: number | null; text: string }[] = []
    let current = { title: null as string | null, number: null as number | null, text: '' }
    for (const line of full.split('\n')) {
      const trimmed = line.trim()
      const heading = detectHeadingInLine(trimmed)
      if (heading) {
        if (current.text.trim().length > 0) sections.push(current)
        current = { title: heading.title, number: heading.number, text: '' }
      } else {
        current.text += line + '\n'
      }
    }
    if (current.text.trim().length > 0) sections.push(current)
    for (const s of sections) {
      const key = s.number ?? s.title ?? '__intro__'
      const chapterId = s.title ? chapterIds.get(key) ?? null : null
      insert.run(bookId, chapterId, null, null, null, s.text.trim())
      count++
    }
  }
  return count
}

// Local single-line heading detector (shared logic with detectChapters).
import { detectChapters as _detect } from '../services/chapters.ts'
import type { DetectedChapter } from '../services/chapters.ts'
function detectHeadingInLine(line: string): DetectedChapter | null {
  const fake = _detect([{ page: 1, text: line }])
  return fake.length > 0 ? fake[0] : null
}

/** POST /api/books/upload — multipart: file + metadata. */
booksRoutes.post('/upload', async (c) => {
  const userId = c.get('userId')
  const form = await c.req.parseBody().catch(() => {
    throw new HttpError(400, 'Invalid upload (expected multipart form data)')
  })
  const file = form.file
  if (!file || typeof file === 'string') throw new HttpError(400, 'Missing file field')
  if (file.size === 0) throw new HttpError(400, 'Uploaded file is empty')
  if (file.size > MAX_FILE_BYTES) throw new HttpError(413, 'File too large (max 150 MB)')

  const kind = kindFromFilename(file.name)
  if (!kind) throw new HttpError(400, 'Unsupported file type — use PDF, DOCX or TXT')

  const title = assertString(form.title ?? file.name.replace(/\.[^.]+$/, ''), 'title', { max: 200 })
  const subject = assertOptionalString(form.subject, 'subject', 100)
  const classLevel = assertOptionalString(form.class_level, 'class_level', 50)
  const board = assertOptionalString(form.board, 'board', 100)
  const sourceType = form.source_type ? assertOneOf(form.source_type, 'source_type', SOURCE_TYPES) : 'upload'
  const attribution = assertOptionalString(form.source_attribution, 'source_attribution', 300)

  const result = db
    .prepare(
      `INSERT INTO books (owner_id, title, board, class_level, subject, source_type, source_attribution, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'processing')`,
    )
    .run(userId, title, board, classLevel, subject, sourceType, attribution)
  const bookId = Number(result.lastInsertRowid)

  const safeName = sanitizeFilename(file.name)
  const dest = join(UPLOAD_DIR, `${bookId}-${safeName}`)
  try {
    writeFileSync(dest, Buffer.from(await file.arrayBuffer()))
  } catch (err) {
    db.prepare("UPDATE books SET status='error', status_detail=? WHERE id=?").run(
      `Could not store uploaded file: ${String(err)}`, bookId,
    )
    throw new HttpError(500, 'Could not store the uploaded file')
  }
  db.prepare('UPDATE books SET file_path = ? WHERE id = ?').run(dest, bookId)

  // Extract + organize. Failures are recorded on the book, not hidden.
  try {
    const pages = await extractPages(dest, kind)
    const detected = detectChapters(pages)
    const insertChapter = db.prepare(
      'INSERT INTO chapters (book_id, number, title) VALUES (?, ?, ?)',
    )
    const chapterIds = new Map<number | string, number>()
    for (const d of detected) {
      const key = d.number ?? d.title
      const r = insertChapter.run(bookId, d.number, d.title)
      chapterIds.set(key, Number(r.lastInsertRowid))
    }
    const chunkCount = insertChunks(bookId, pages, detected, chapterIds, kind)

    if (chunkCount === 0) {
      const detail = hasNoTextLayer(pages) && kind === 'pdf'
        ? 'No text layer found — this PDF is likely scanned. OCR is not configured yet, so nothing was extracted.'
        : 'No extractable text found in this file.'
      db.prepare("UPDATE books SET status='error', status_detail=? WHERE id=?").run(detail, bookId)
      logger.warn(`Book ${bookId} (${title}) extracted 0 chunks: ${detail}`)
    } else {
      db.prepare("UPDATE books SET status='ready', status_detail=NULL WHERE id=?").run(bookId)
      logger.info(`Book ${bookId} (${title}): ${detected.length} chapters, ${chunkCount} chunks`)
    }
  } catch (err) {
    const detail = `Extraction failed: ${err instanceof Error ? err.message : String(err)}`
    db.prepare("UPDATE books SET status='error', status_detail=? WHERE id=?").run(detail, bookId)
    logger.error(`Book ${bookId} extraction failed:`, err)
  }

  return c.json({ book: serializeBook(getOwnedBook(bookId, userId)) }, 201)
})

/** GET /api/books — list with chapter/chunk counts. */
booksRoutes.get('/', (c) => {
  const userId = c.get('userId')
  const rows = db
    .prepare(
      `SELECT b.*,
        (SELECT COUNT(*) FROM chapters ch WHERE ch.book_id = b.id) AS chapter_count,
        (SELECT COUNT(*) FROM chunks ck WHERE ck.book_id = b.id) AS chunk_count
       FROM books b WHERE b.owner_id = ? ORDER BY b.created_at DESC`,
    )
    .all(userId) as unknown as (BookRow & { chapter_count: number; chunk_count: number })[]
  return c.json({ books: rows.map((r) => serializeBook(r, r)) })
})

/** GET /api/books/:id — full detail with chapters, topics and chunk stats. */
booksRoutes.get('/:id', (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const chapters = db
    .prepare(
      `SELECT ch.id, ch.number, ch.title,
        (SELECT MIN(ck.page_start) FROM chunks ck WHERE ck.chapter_id = ch.id) AS page_start,
        (SELECT MAX(ck.page_end) FROM chunks ck WHERE ck.chapter_id = ch.id) AS page_end,
        (SELECT COUNT(*) FROM chunks ck WHERE ck.chapter_id = ch.id) AS chunk_count
       FROM chapters ch WHERE ch.book_id = ? ORDER BY
         CASE WHEN ch.number IS NULL THEN 1 ELSE 0 END, ch.number, ch.id`,
    )
    .all(book.id) as unknown as {
    id: number; number: number | null; title: string
    page_start: number | null; page_end: number | null; chunk_count: number
  }[]
  const chaptersOut = chapters.map((ch) => ({
    id: ch.id,
    number: ch.number,
    title: ch.title,
    pageStart: ch.page_start,
    pageEnd: ch.page_end,
    chunkCount: ch.chunk_count,
  }))
  const topics = db
    .prepare(
      `SELECT t.id, t.title, t.chapter_id FROM topics t
       JOIN chapters ch ON ch.id = t.chapter_id WHERE ch.book_id = ? ORDER BY t.id`,
    )
    .all(book.id) as unknown as { id: number; title: string; chapter_id: number }[]
  return c.json({
    book: serializeBook(book),
    chapters: chaptersOut,
    topics: topics.map((t) => ({ id: t.id, title: t.title, chapterId: t.chapter_id })),
  })
})

/** GET /api/books/:id/chunks?chapter_id=&limit= — raw extracted text for verification. */
booksRoutes.get('/:id/chunks', (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const chapterId = Number(c.req.query('chapter_id') ?? 0) || null
  const limitRaw = Number(c.req.query('limit') ?? 20)
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 && limitRaw <= 100 ? limitRaw : 20

  const rows = chapterId
    ? db
        .prepare(
          'SELECT id, page_start, page_end, text FROM chunks WHERE book_id = ? AND chapter_id = ? ORDER BY page_start LIMIT ?',
        )
        .all(book.id, chapterId, limit)
    : db
        .prepare('SELECT id, page_start, page_end, text FROM chunks WHERE book_id = ? ORDER BY page_start LIMIT ?')
        .all(book.id, limit)

  return c.json({
    chunks: (rows as unknown as { id: number; page_start: number | null; page_end: number | null; text: string }[]).map(
      (ck) => ({ id: ck.id, pageStart: ck.page_start, pageEnd: ck.page_end, text: ck.text.slice(0, 2000) }),
    ),
  })
})

/** DELETE /api/books/:id — removes DB rows (cascade) and the stored file. */
booksRoutes.delete('/:id', (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  db.prepare('DELETE FROM books WHERE id = ?').run(book.id)
  if (book.file_path && existsSync(book.file_path)) {
    try {
      unlinkSync(book.file_path)
    } catch (err) {
      logger.warn(`Could not delete file for book ${book.id}:`, err)
    }
  }
  return c.json({ ok: true })
})

/** POST /api/books/:id/chapters — manually add a chapter. */
booksRoutes.post('/:id/chapters', async (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const body = asObject(await c.req.json().catch(() => null))
  const title = assertString(body.title, 'title', { max: 120 })
  const number = typeof body.number === 'number' && Number.isInteger(body.number) ? body.number : null
  const r = db.prepare('INSERT INTO chapters (book_id, number, title) VALUES (?, ?, ?)').run(book.id, number, title)
  return c.json({ chapter: { id: Number(r.lastInsertRowid), number, title } }, 201)
})

/** PATCH /api/books/:id/chapters/:cid — rename/retitle. */
booksRoutes.patch('/:id/chapters/:cid', async (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const cid = Number(c.req.param('cid'))
  const row = db.prepare('SELECT id FROM chapters WHERE id = ? AND book_id = ?').get(cid, book.id)
  if (!row) throw new HttpError(404, 'Chapter not found')
  const body = asObject(await c.req.json().catch(() => null))
  const title = assertString(body.title, 'title', { max: 120 })
  db.prepare('UPDATE chapters SET title = ? WHERE id = ?').run(title, cid)
  return c.json({ ok: true })
})

/** DELETE /api/books/:id/chapters/:cid */
booksRoutes.delete('/:id/chapters/:cid', (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const cid = Number(c.req.param('cid'))
  const row = db.prepare('SELECT id FROM chapters WHERE id = ? AND book_id = ?').get(cid, book.id)
  if (!row) throw new HttpError(404, 'Chapter not found')
  db.prepare('DELETE FROM chapters WHERE id = ?').run(cid)
  return c.json({ ok: true })
})

/** POST /api/books/:id/chapters/:cid/topics */
booksRoutes.post('/:id/chapters/:cid/topics', async (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const cid = Number(c.req.param('cid'))
  const row = db.prepare('SELECT id FROM chapters WHERE id = ? AND book_id = ?').get(cid, book.id)
  if (!row) throw new HttpError(404, 'Chapter not found')
  const body = asObject(await c.req.json().catch(() => null))
  const title = assertString(body.title, 'title', { max: 120 })
  const r = db.prepare('INSERT INTO topics (chapter_id, title) VALUES (?, ?)').run(cid, title)
  return c.json({ topic: { id: Number(r.lastInsertRowid), title, chapter_id: cid } }, 201)
})

/** DELETE /api/books/:id/chapters/:cid/topics/:tid */
booksRoutes.delete('/:id/chapters/:cid/topics/:tid', (c) => {
  const userId = c.get('userId')
  const book = getOwnedBook(Number(c.req.param('id')), userId)
  const cid = Number(c.req.param('cid'))
  const tid = Number(c.req.param('tid'))
  const row = db
    .prepare(
      `SELECT t.id FROM topics t JOIN chapters ch ON ch.id = t.chapter_id
       WHERE t.id = ? AND t.chapter_id = ? AND ch.book_id = ?`,
    )
    .get(tid, cid, book.id)
  if (!row) throw new HttpError(404, 'Topic not found')
  db.prepare('DELETE FROM topics WHERE id = ?').run(tid)
  return c.json({ ok: true })
})

export { dirname }
