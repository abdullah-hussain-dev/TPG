/**
 * Book management: upload or URL import → extract/OCR → organize. All
 * endpoints are owner-scoped and validate everything before touching the DB.
 */
import { Hono } from 'hono'
import { db } from '../db/index.ts'
import { getSessionUser } from '../lib/session.ts'
import { HttpError, assertOptionalString, assertString, asObject, assertOneOf } from '../lib/validate.ts'
import { extractPages, kindFromFilename } from '../services/extract.ts'
import { ingestBook, organizeExtraction } from '../services/ingest.ts'
import { downloadBook, validateImportUrl } from '../services/fetchUrl.ts'
import { ocrInfo } from '../services/ocr.ts'
import { UPLOAD_DIR } from '../lib/storage.ts'
import { existsSync, writeFileSync, unlinkSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { logger } from '../lib/logger.ts'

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
  source_url: string | null
  file_path: string | null
  status: string
  status_detail: string | null
  extraction_method: string | null
  page_count: number | null
  text_page_count: number | null
  ocr_page_count: number | null
  ocr_failed_pages: number | null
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
    sourceUrl: b.source_url,
    status: b.status,
    statusDetail: b.status_detail,
    extractionMethod: b.extraction_method,
    pageCount: b.page_count,
    textPageCount: b.text_page_count,
    ocrPageCount: b.ocr_page_count,
    ocrFailedPages: b.ocr_failed_pages,
    createdAt: b.created_at,
    ...(extra ? { chapterCount: extra.chapter_count, chunkCount: extra.chunk_count } : {}),
  }
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').slice(0, 120)
  return cleaned.length > 0 ? cleaned : 'upload'
}

function setBookStatus(bookId: number, status: string, detail: string | null): void {
  db.prepare('UPDATE books SET status = ?, status_detail = ? WHERE id = ?').run(status, detail, bookId)
}

/** Extract with OCR (if needed) in the background so the HTTP request returns. */
function startBackgroundIngest(bookId: number, filePath: string, kind: 'pdf' | 'docx' | 'txt'): void {
  void (async () => {
    let lastProgress = 0
    try {
      setBookStatus(bookId, 'processing', 'Extracting text and preparing OCR…')
      const stats = await ingestBook(bookId, filePath, kind, {
        ocr: true,
        onOcrProgress: (done, total) => {
          const now = Date.now()
          if (now - lastProgress < 1500 && done < total) return
          lastProgress = now
          setBookStatus(bookId, 'processing', `OCR ${done}/${total} pages…`)
        },
      })
      logger.info(
        `Book ${bookId} ready: ${stats.chapterCount} chapters, ${stats.chunkCount} chunks, ` +
          `${stats.extraction.ocrPages} OCR pages`,
      )
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      setBookStatus(bookId, 'error', detail)
      logger.error(`Book ${bookId} ingestion failed:`, err)
    }
  })()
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
  const attribution = assertOptionalString(form.source_attribution, 'source_attribution', 500)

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
    setBookStatus(bookId, 'error', `Could not store uploaded file: ${String(err)}`)
    throw new HttpError(500, 'Could not store the uploaded file')
  }
  db.prepare('UPDATE books SET file_path = ? WHERE id = ?').run(dest, bookId)

  try {
    // Probe the text layer without OCR. Text books finish synchronously (as
    // before); scanned pages are handed to the background OCR job.
    const probe = await extractPages(dest, kind, { ocr: false })
    if (probe.needsOcr) {
      const info = ocrInfo()
      if (!info.available) {
        setBookStatus(
          bookId,
          'error',
          `${probe.totalPages - probe.textPages} page(s) have no text layer and OCR is not installed. ` +
            'Run `pnpm ocr:install`, then re-import this book.',
        )
      } else {
        setBookStatus(bookId, 'processing', 'Queued for OCR…')
        startBackgroundIngest(bookId, dest, kind)
      }
    } else {
      organizeExtraction(bookId, probe, kind)
    }
  } catch (err) {
    const detail = `Extraction failed: ${err instanceof Error ? err.message : String(err)}`
    setBookStatus(bookId, 'error', detail)
    logger.error(`Book ${bookId} extraction failed:`, err)
  }

  return c.json({ book: serializeBook(getOwnedBook(bookId, userId)) }, 201)
})

/** POST /api/books/import-url — download a public book and process it in the background. */
booksRoutes.post('/import-url', async (c) => {
  const userId = c.get('userId')
  const body = asObject(await c.req.json().catch(() => null))
  const rawUrl = assertString(body.url, 'url', { max: 2000 })
  const info = await validateImportUrl(rawUrl)

  const providedTitle = assertOptionalString(body.title, 'title', 200)
  const subject = assertOptionalString(body.subject, 'subject', 100)
  const classLevel = assertOptionalString(body.class_level, 'class_level', 50)
  const board = assertOptionalString(body.board, 'board', 100)
  const sourceType = body.source_type
    ? assertOneOf(body.source_type, 'source_type', SOURCE_TYPES)
    : 'public'
  const attribution = assertOptionalString(body.source_attribution, 'source_attribution', 500)

  const result = db
    .prepare(
      `INSERT INTO books
         (owner_id, title, board, class_level, subject, source_type, source_attribution, source_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing')`,
    )
    .run(
      userId,
      providedTitle ?? 'Imported book',
      board,
      classLevel,
      subject,
      sourceType,
      attribution,
      info.normalized,
    )
  const bookId = Number(result.lastInsertRowid)

  void (async () => {
    let tempPath: string | null = null
    try {
      setBookStatus(bookId, 'processing', 'Downloading…')
      const downloaded = await downloadBook(info.normalized, UPLOAD_DIR, bookId)
      tempPath = downloaded.tempPath

      if (!db.prepare('SELECT id FROM books WHERE id = ?').get(bookId)) {
        if (existsSync(tempPath)) unlinkSync(tempPath)
        return
      }

      const dest = join(UPLOAD_DIR, `${bookId}-${sanitizeFilename(downloaded.filename)}`)
      renameSync(tempPath, dest)
      tempPath = null
      db.prepare('UPDATE books SET file_path = ?, source_url = ? WHERE id = ?').run(
        dest,
        downloaded.finalUrl,
        bookId,
      )

      if (!providedTitle) {
        const title = downloaded.filename
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim()
        if (title) db.prepare('UPDATE books SET title = ? WHERE id = ?').run(title.slice(0, 200), bookId)
      }

      startBackgroundIngest(bookId, dest, downloaded.kind)
    } catch (err) {
      if (tempPath && existsSync(tempPath)) {
        try {
          unlinkSync(tempPath)
        } catch {
          /* best effort */
        }
      }
      const detail = err instanceof Error ? err.message : String(err)
      setBookStatus(bookId, 'error', detail)
      logger.error(`URL import for book ${bookId} failed:`, err)
    }
  })()

  return c.json({ book: serializeBook(getOwnedBook(bookId, userId)), job: 'queued' }, 202)
})

/** GET /api/books/ocr-status — is local Tesseract ready? */
booksRoutes.get('/ocr-status', (c) => {
  const info = ocrInfo(true)
  return c.json({
    available: info.available,
    source: info.source,
    version: info.version,
    installCommand: 'pnpm ocr:install',
  })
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
