/**
 * Turn an extraction result into chapters and searchable chunks.
 *
 * Shared by the upload route, the URL importer and the batch syllabus import
 * so all three paths behave identically.
 */
import { db } from '../db/index.ts'
import { logger } from '../lib/logger.ts'
import {
  extractPages,
  type BookKind,
  type ExtractionResult,
} from './extract.ts'
import { detectChapters, type DetectedChapter } from './chapters.ts'

export interface IngestOptions {
  ocr?: boolean
  onOcrProgress?: (done: number, total: number) => void
}

export interface IngestStats {
  extraction: ExtractionResult
  chapterCount: number
  chunkCount: number
}

function chapterKey(d: DetectedChapter): string {
  return d.number !== null ? `n:${d.number}` : `t:${d.title}`
}

function insertChunks(
  bookId: number,
  pages: { page: number | null; text: string }[],
  detected: DetectedChapter[],
  chapterIds: Map<string, number>,
  kind: BookKind,
): number {
  const insert = db.prepare(
    'INSERT INTO chunks (book_id, chapter_id, topic_id, page_start, page_end, text) VALUES (?, ?, ?, ?, ?, ?)',
  )
  let count = 0

  if (kind === 'pdf') {
    let currentChapter: number | null = null
    let detIdx = 0
    for (const p of pages) {
      while (
        detIdx < detected.length &&
        detected[detIdx].page !== null &&
        (detected[detIdx].page as number) < (p.page as number)
      ) {
        currentChapter = chapterIds.get(chapterKey(detected[detIdx])) ?? currentChapter
        detIdx++
      }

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

      // A TOC-derived chapter has an estimated page but no heading lines to
      // split on. Attribute the whole page to the first chapter that starts
      // here so its opener is not lost to the previous chapter.
      const hasHeading = onThisPage.some((h) => {
        const heading = (h.headingLines?.[0] ?? h.rawLine).trim()
        return heading.length > 0 && p.text.split('\n').some((line) => line.trim() === heading)
      })
      if (!hasHeading) {
        const text = p.text.trim()
        if (text.length > 0) {
          const firstChapter = chapterIds.get(chapterKey(onThisPage[0])) ?? currentChapter
          insert.run(bookId, firstChapter, null, p.page, p.page, text)
          count++
          currentChapter = firstChapter
        }
        continue
      }

      // One or more chapters start on this page: split the page text at the
      // heading line so each segment is attributed to the right chapter.
      const segments: { chapterId: number | null; text: string }[] = []
      let buffer: string[] = []
      let bufferChapter = currentChapter
      for (const line of p.text.split('\n')) {
        const hit = onThisPage.find((h) => (h.headingLines?.[0] ?? h.rawLine) === line.trim())
        if (hit) {
          if (buffer.some((l) => l.trim().length > 0)) {
            segments.push({ chapterId: bufferChapter, text: buffer.join('\n') })
          }
          buffer = [line]
          bufferChapter = chapterIds.get(chapterKey(hit)) ?? null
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
    return count
  }

  // DOCX/TXT: one text blob — split at the detected heading lines in order.
  const full = pages.map((p) => p.text).join('\n')
  if (!full.trim()) return 0
  const lines = full.split('\n')
  const positions: { index: number; chapter: DetectedChapter }[] = []
  let searchFrom = 0
  for (const d of detected) {
    const needle = d.rawLine.trim()
    for (let i = searchFrom; i < lines.length; i++) {
      if (lines[i].trim() === needle) {
        positions.push({ index: i, chapter: d })
        searchFrom = i + 1
        break
      }
    }
  }

  if (positions.length === 0) {
    insert.run(bookId, null, null, null, null, full.trim())
    return 1
  }

  const pushSegment = (text: string, chapterId: number | null) => {
    const trimmed = text.trim()
    if (!trimmed) return
    insert.run(bookId, chapterId, null, null, null, trimmed)
    count++
  }

  pushSegment(lines.slice(0, positions[0].index).join('\n'), null)
  for (let i = 0; i < positions.length; i++) {
    const start = positions[i].index
    const end = i + 1 < positions.length ? positions[i + 1].index : lines.length
    pushSegment(lines.slice(start, end).join('\n'), chapterIds.get(chapterKey(positions[i].chapter)) ?? null)
  }
  return count
}

function readyDetail(extraction: ExtractionResult): string | null {
  const parts = [...extraction.warnings]
  if (extraction.ocrPages > 0) {
    parts.push(
      `OCR was used for ${extraction.ocrPages} of ${extraction.totalPages} page(s). ` +
        'OCR text can contain recognition errors — verify against the original PDF.',
    )
  }
  if (extraction.ocrFailedPages > 0) {
    parts.push(`OCR returned no text for ${extraction.ocrFailedPages} page(s).`)
  }
  return parts.length > 0 ? parts.join(' ') : null
}

/** Organize an already-extracted book. Throws if there is no text at all. */
export function organizeExtraction(
  bookId: number,
  extraction: ExtractionResult,
  kind: BookKind,
): IngestStats {
  const detected = detectChapters(extraction.pages)
  const insertChapter = db.prepare('INSERT INTO chapters (book_id, number, title) VALUES (?, ?, ?)')
  const chapterIds = new Map<string, number>()

  db.exec('BEGIN')
  try {
    // A retry replaces any previous extraction for this book.
    db.prepare('DELETE FROM chunks WHERE book_id = ?').run(bookId)
    db.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId)

    for (const d of detected) {
      const r = insertChapter.run(bookId, d.number, d.title)
      chapterIds.set(chapterKey(d), Number(r.lastInsertRowid))
    }
    const chunkCount = insertChunks(bookId, extraction.pages, detected, chapterIds, kind)
    if (chunkCount === 0) {
      throw new Error(
        extraction.warnings[0] ??
          'No extractable text found. If this PDF is scanned, install OCR with `pnpm ocr:install` and re-import it.',
      )
    }

    db.prepare(
      `UPDATE books SET status = 'ready', status_detail = ?, extraction_method = ?,
         page_count = ?, text_page_count = ?, ocr_page_count = ?, ocr_failed_pages = ?
       WHERE id = ?`,
    ).run(
      readyDetail(extraction),
      extraction.method,
      extraction.totalPages,
      extraction.textPages,
      extraction.ocrPages,
      extraction.ocrFailedPages,
      bookId,
    )
    db.exec('COMMIT')

    logger.info(
      `Book ${bookId}: ${detected.length} chapters, ${chunkCount} chunks, ` +
        `${extraction.textPages} text pages, ${extraction.ocrPages} OCR pages`,
    )
    return { extraction, chapterCount: detected.length, chunkCount }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

/** Extract (with optional OCR) and organize a book file. */
export async function ingestBook(
  bookId: number,
  filePath: string,
  kind: BookKind,
  opts: IngestOptions = {},
): Promise<IngestStats> {
  const extraction = await extractPages(filePath, kind, {
    ocr: opts.ocr ?? true,
    onOcrProgress: opts.onOcrProgress,
  })
  if (extraction.needsOcr && extraction.ocrPages === 0 && extraction.textPages === 0) {
    throw new Error(
      extraction.warnings[0] ??
        'No text layer found. If this PDF is scanned, install OCR with `pnpm ocr:install` and re-import it.',
    )
  }
  return organizeExtraction(bookId, extraction, kind)
}
