#!/usr/bin/env node
/**
 * Re-run chapter detection for an imported PDF using page text already stored
 * in the database. This avoids re-downloading and re-OCR'ing a book after a
 * chapter-heuristic fix.
 *
 * Usage:
 *   node scripts/redetect-chapters.mjs --book=3          # dry run, show changes
 *   node scripts/redetect-chapters.mjs --book=3 --apply  # rewrite chapters/chunks
 *
 * Only works for PDF imports, where every chunk carries its 1-based page number.
 */
import { db } from '../server/db/index.ts'
import { detectChapters } from '../server/services/chapters.ts'
import { organizeExtraction } from '../server/services/ingest.ts'

function parseArgs(argv) {
  const options = { book: null, apply: false }
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true
    else if (arg.startsWith('--book=')) options.book = Number(arg.slice('--book='.length))
    else {
      console.error(`Unknown argument: ${arg}`)
      process.exit(2)
    }
  }
  if (!Number.isInteger(options.book) || options.book <= 0) {
    console.error('Usage: node scripts/redetect-chapters.mjs --book=<id> [--apply]')
    process.exit(2)
  }
  return options
}

const options = parseArgs(process.argv.slice(2))

const book = db
  .prepare(
    `SELECT id, title, status, status_detail, extraction_method, page_count,
            text_page_count, ocr_page_count, ocr_failed_pages, file_path
     FROM books WHERE id = ?`,
  )
  .get(options.book)

if (!book) {
  console.error(`Book ${options.book} not found.`)
  process.exit(1)
}
if (book.status !== 'ready') {
  console.error(`Book ${book.id} is "${book.status}", not ready; refusing to rewrite it.`)
  process.exit(1)
}
if (!book.file_path || !book.file_path.toLowerCase().endsWith('.pdf')) {
  console.error(`Book ${book.id} is not a PDF import; this script only rebuilds PDFs.`)
  process.exit(1)
}
if (!book.page_count) {
  console.error(`Book ${book.id} has no page_count; cannot reconstruct pages.`)
  process.exit(1)
}

// One chunk per page normally, but a page containing a chapter boundary is
// split into two chunks. Concatenating chunks in insertion order rebuilds the
// page text closely enough for heading detection.
const rows = db
  .prepare(
    `SELECT page_start, page_end, text FROM chunks
     WHERE book_id = ? AND page_start IS NOT NULL
     ORDER BY page_start, id`,
  )
  .all(book.id)

const byPage = new Map()
for (const row of rows) {
  const list = byPage.get(row.page_start) ?? []
  list.push(row.text)
  byPage.set(row.page_start, list)
}

const pages = []
let chars = 0
for (let page = 1; page <= book.page_count; page++) {
  const text = (byPage.get(page) ?? []).join('\n')
  chars += text.length
  pages.push({ page, text })
}

const oldChapters = db
  .prepare(
    `SELECT number, title FROM chapters
     WHERE book_id = ?
     ORDER BY CASE WHEN number IS NULL THEN 1 ELSE 0 END, number, id`,
  )
  .all(book.id)

const detected = detectChapters(pages)

console.log(`Book ${book.id}: ${book.title}`)
console.log(
  `  ${book.page_count} pages, ${pages.filter((p) => p.text.trim()).length} with text, ` +
    `${chars} chars from ${rows.length} chunks`,
)
console.log(`  extraction: ${book.extraction_method} (${book.text_page_count} text, ${book.ocr_page_count} OCR)`)
console.log(`\nOld chapters (${oldChapters.length}):`)
for (const chapter of oldChapters) {
  console.log(`  ${String(chapter.number ?? '—').padStart(2)}  ${chapter.title}`)
}
console.log(`\nNew chapters (${detected.length}):`)
for (const chapter of detected) {
  console.log(`  ${String(chapter.number ?? '—').padStart(2)}  p${String(chapter.page ?? '?').padStart(3)}  ${chapter.title}`)
}

if (!options.apply) {
  console.log('\nDry run. Re-run with --apply to replace chapters and re-assign chunks.')
  process.exit(0)
}

const extraction = {
  pages,
  method: book.extraction_method ?? 'text',
  totalPages: book.page_count,
  textPages: book.text_page_count ?? 0,
  ocrPages: book.ocr_page_count ?? 0,
  ocrFailedPages: book.ocr_failed_pages ?? 0,
  needsOcr: false,
  warnings: [],
}

const stats = organizeExtraction(book.id, extraction, 'pdf')
// organizeExtraction rebuilds the status detail from warnings; keep the
// original OCR/provenance note instead.
db.prepare('UPDATE books SET status_detail = ? WHERE id = ?').run(book.status_detail, book.id)

console.log(
  `\nApplied: ${stats.chapterCount} chapters, ${stats.chunkCount} chunks ` +
    `(page text rebuilt from ${rows.length} old chunks).`,
)
