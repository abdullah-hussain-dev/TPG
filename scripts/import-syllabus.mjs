#!/usr/bin/env node
/**
 * Import the official PECTAA/PCTB Class 9 English-medium science books.
 *
 * This is a local batch job, not a web request: it uses the same downloader,
 * OCR and chapter pipeline as the app, but writes directly to the local DB so
 * a long OCR run is not tied to an HTTP connection.
 *
 * Usage:
 *   node scripts/import-syllabus.mjs                    # import missing books
 *   node scripts/import-syllabus.mjs --check            # verify PDF/OCR tools
 *   node scripts/import-syllabus.mjs --list             # list import keys
 *   node scripts/import-syllabus.mjs --dry-run          # show planned work
 *   node scripts/import-syllabus.mjs --force            # delete + re-import
 *   node scripts/import-syllabus.mjs --only=math,physics
 *   node scripts/import-syllabus.mjs --owner=you@example.com
 *   node scripts/import-syllabus.mjs --skip-errors      # leave failed books alone
 *
 * Failed imports are retried by default. A usable downloaded file is reused,
 * so a failure during extraction does not force another download.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { migrate } from '../server/db/migrate.ts'
import { db } from '../server/db/index.ts'
import { UPLOAD_DIR } from '../server/lib/storage.ts'
import { downloadBook } from '../server/services/fetchUrl.ts'
import { kindFromFilename } from '../server/services/extract.ts'
import { ingestBook } from '../server/services/ingest.ts'
import { ocrInfo } from '../server/services/ocr.ts'

const BOOKS = [
  {
    key: 'math',
    title: 'Mathematics 9 — PCTB (2025-26)',
    subject: 'Mathematics',
    url: 'https://drive.usercontent.google.com/download?id=1IHxM96F221JY3uL4jEIRWQ8NxskXyilF&export=download&confirm=t',
  },
  {
    key: 'physics',
    title: 'Physics 9 — PCTB (2025-26)',
    subject: 'Physics',
    url: 'https://drive.usercontent.google.com/download?id=14TEL4poDp5vvAP7JZ3dYXJ4U_9fPexm3&export=download&confirm=t',
  },
  {
    key: 'chemistry',
    title: 'Chemistry 9 — PCTB (2025-26)',
    subject: 'Chemistry',
    url: 'https://drive.usercontent.google.com/download?id=1OY1Unpm8VkLCGQfbLFrE8wLn3fzXmZpc&export=download&confirm=t',
  },
  {
    key: 'biology',
    title: 'Biology 9 — PCTB (2025-26)',
    subject: 'Biology',
    url: 'https://drive.usercontent.google.com/download?id=1rH5qC3FM12nPcH1zIVbm25tMKWxMv-3P&export=download&confirm=t',
  },
  {
    key: 'computer',
    title: 'Computer Science 9 — PCTB (2025-26)',
    subject: 'Computer Science',
    url: 'https://drive.usercontent.google.com/download?id=1K9AWmNIjYFUNWE_F8JkELmlEkZO9Ms85&export=download&confirm=t',
  },
]

const ATTRIBUTION =
  'Punjab Curriculum and Textbook Board (PCTB), Government of Punjab — official e-book, 2025-26. ' +
  'Source: https://pectaa.edu.pk/books-and-publications/'

const REQUIRED_PDF_TOOLS = ['pdfinfo', 'pdftotext']
const OCR_PDF_TOOLS = ['pdftoppm']
const OPTIONAL_PDF_TOOLS = ['pdftohtml']

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`)
}

function fail(message) {
  console.error(`[${new Date().toISOString()}] ERROR: ${message}`)
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function parseArgs(argv) {
  const options = {
    force: false,
    only: null,
    owner: null,
    dryRun: false,
    help: false,
    list: false,
    check: false,
    retryFailed: true,
    dpi: null,
    concurrency: null,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--force') options.force = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--list') options.list = true
    else if (arg === '--check') options.check = true
    else if (arg === '--skip-errors') options.retryFailed = false
    else if (arg === '--only') options.only = argv[++i] ?? ''
    else if (arg.startsWith('--only=')) options.only = arg.slice('--only='.length)
    else if (arg === '--owner') options.owner = argv[++i] ?? ''
    else if (arg.startsWith('--owner=')) options.owner = arg.slice('--owner='.length)
    else if (arg === '--dpi') options.dpi = argv[++i] ?? ''
    else if (arg.startsWith('--dpi=')) options.dpi = arg.slice('--dpi='.length)
    else if (arg === '--concurrency') options.concurrency = argv[++i] ?? ''
    else if (arg.startsWith('--concurrency=')) options.concurrency = arg.slice('--concurrency='.length)
    else {
      fail(`Unknown argument: ${arg}`)
      printHelp()
      process.exit(2)
    }
  }

  if (options.only !== null) {
    options.only = new Set(
      String(options.only)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    )
  }
  return options
}

function printHelp() {
  console.log(`TPG syllabus importer

Usage:
  node scripts/import-syllabus.mjs [options]

Options:
  --check                Verify PDF tools and local OCR, then exit
  --list                 List the books in the bundled catalog
  --dry-run              Show what would be imported, without touching files or DB
  --force                Delete and re-import books that are already ready
  --skip-errors          Do not retry books whose last import failed
  --only=<keys>          Comma-separated keys from --list
  --owner=<email>        Teacher account to own the books (default: first teacher)
  --dpi=<number>         OCR render DPI (default: 200)
  --concurrency=<n>      OCR worker count (default: 2 on this machine)
  --help                 Show this help

Environment:
  TPG_OWNER_EMAIL        Same as --owner
  TPG_OCR_DPI            Same as --dpi
  TPG_OCR_CONCURRENCY    Same as --concurrency`)
}

function runTool(binary, args) {
  const result = spawnSync(binary, args, {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env },
  })
  if (result.error || result.status !== 0) return null
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n')[0]?.trim() ?? null
}

function checkTools() {
  const pdf = new Map()
  for (const binary of [...REQUIRED_PDF_TOOLS, ...OCR_PDF_TOOLS, ...OPTIONAL_PDF_TOOLS]) {
    pdf.set(binary, runTool(binary, ['-v']))
  }
  const ocr = ocrInfo(true)
  const missingRequired = [...REQUIRED_PDF_TOOLS, ...OCR_PDF_TOOLS].filter(
    (binary) => !pdf.get(binary),
  )
  const missingOptional = OPTIONAL_PDF_TOOLS.filter((binary) => !pdf.get(binary))
  return { pdf, ocr, missingRequired, missingOptional, ok: missingRequired.length === 0 && ocr.available }
}

function reportTools() {
  const checks = checkTools()
  console.log('PDF tools')
  for (const [binary, version] of checks.pdf) {
    const required = REQUIRED_PDF_TOOLS.includes(binary) || OCR_PDF_TOOLS.includes(binary)
    console.log(`  ${binary.padEnd(12)} ${version ?? (required ? 'MISSING' : 'optional, missing')}`)
  }
  console.log('OCR')
  if (checks.ocr.available) {
    console.log(`  tesseract   ${checks.ocr.version ?? 'available'} (${checks.ocr.source})`)
    console.log(`  tessdata    ${checks.ocr.tessdata}`)
  } else {
    console.log('  tesseract   MISSING — run `pnpm ocr:install`')
  }
  if (checks.missingRequired.length > 0) {
    console.log(`\nMissing required tools: ${checks.missingRequired.join(', ')}`)
    console.log('Install poppler-utils with your package manager, then re-run --check.')
  }
  if (checks.missingOptional.length > 0) {
    console.log(`\nOptional tools missing: ${checks.missingOptional.join(', ')}`)
    console.log('Watermark cleanup is less precise without pdftohtml, but imports still work.')
  }
  console.log(checks.ok ? '\nTool check: PASS' : '\nTool check: FAIL')
  return checks
}

function safeFilename(name) {
  const base = name.split(/[\\/]/).pop() ?? 'book'
  const cleaned = base
    .replace(/[^\p{L}\p{N}._\- ]+/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || 'book'
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function findOwner(ownerEmail) {
  const row = ownerEmail
    ? db.prepare("SELECT id, email FROM users WHERE email = ? AND role = 'teacher'").get(ownerEmail)
    : db.prepare("SELECT id, email FROM users WHERE role = 'teacher' ORDER BY id LIMIT 1").get()
  if (!row) {
    throw new Error(
      ownerEmail
        ? `No teacher account found for ${ownerEmail}.`
        : 'No teacher account found. Register in the app first, or pass --owner=you@example.com.',
    )
  }
  return row
}

function existingBook(ownerId, spec) {
  return db
    .prepare(
      `SELECT id, status, status_detail, file_path, source_url
       FROM books
       WHERE owner_id = ? AND (source_url = ? OR title = ?)
       ORDER BY CASE WHEN source_url = ? THEN 0 ELSE 1 END, id DESC
       LIMIT 1`,
    )
    .get(ownerId, spec.url, spec.title, spec.url)
}

function deleteBook(book, { keepFile = false } = {}) {
  db.prepare('DELETE FROM books WHERE id = ?').run(book.id)
  if (!keepFile && book.file_path && existsSync(book.file_path)) {
    try {
      unlinkSync(book.file_path)
    } catch {
      /* best effort */
    }
  }
}

function createBook(owner, spec) {
  const result = db
    .prepare(
      `INSERT INTO books
         (owner_id, title, board, class_level, subject, source_type, source_attribution, source_url, status, status_detail)
       VALUES (?, ?, ?, ?, ?, 'public', ?, ?, 'processing', 'Queued…')`,
    )
    .run(
      owner.id,
      spec.title,
      'PCTB (Punjab Curriculum & Textbook Board)',
      'Class 9',
      spec.subject,
      ATTRIBUTION,
      spec.url,
    )
  return Number(result.lastInsertRowid)
}

function setStatus(bookId, status, detail) {
  db.prepare('UPDATE books SET status = ?, status_detail = ? WHERE id = ?').run(status, detail, bookId)
}

function summary(bookId) {
  const book = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId)
  if (!book) return null
  const chapters = db
    .prepare(
      `SELECT number, title FROM chapters
       WHERE book_id = ?
       ORDER BY CASE WHEN number IS NULL THEN 1 ELSE 0 END, number, id`,
    )
    .all(bookId)
  const chunks = db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE book_id = ?').get(bookId)
  return { book, chapters, chunks: chunks.n }
}

function printSummary(row) {
  if (!row) {
    log('Book row is missing; it may have been removed while the import was running.')
    return
  }
  const { book, chapters, chunks } = row
  const pageText = book.page_count
    ? `${book.page_count} pages (${book.text_page_count ?? 0} text, ${book.ocr_page_count ?? 0} OCR)`
    : 'no page count'
  log(`${book.title}: ${book.status} — ${pageText}, ${chapters.length} chapters, ${chunks} chunks`)
  for (const chapter of chapters.slice(0, 20)) {
    log(`  ${chapter.number !== null ? `Ch ${chapter.number}` : '—'}: ${chapter.title}`)
  }
  if (chapters.length > 20) log(`  … ${chapters.length - 20} more chapters`)
  if (book.status_detail) log(`  note: ${book.status_detail}`)
}

function isRetryableDownloadError(error) {
  const message = error instanceof Error ? error.message : String(error)
  if (/HTTP 4\d\d/i.test(message) && !/HTTP 429/i.test(message)) return false
  return !/too large|not a valid|returned an empty file|web page|identify the file type|compressed content|embedded credentials|private|loopback|link-local|resolve|blocked/i.test(
    message,
  )
}

async function downloadWithRetry(spec, bookId) {
  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await downloadBook(spec.url, UPLOAD_DIR, bookId)
    } catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      if (attempt === 3 || !isRetryableDownloadError(error)) {
        throw error
      }
      const delay = attempt * 2000
      log(`Book ${bookId}: download attempt ${attempt} failed (${message}); retrying in ${delay / 1000}s…`)
      await sleep(delay)
    }
  }
  throw lastError
}

async function importBook(owner, spec, options) {
  const existing = existingBook(owner.id, spec)
  let bookId
  let filePath = null
  let kind = null

  if (existing) {
    if (options.force) {
      log(`Deleting existing book ${existing.id} for ${spec.title}…`)
      deleteBook(existing)
    } else if (existing.status === 'ready') {
      log(`Skipping ${spec.title}: already ready as book ${existing.id}. Use --force to re-import.`)
      return { ok: true, bookId: existing.id, skipped: true }
    } else if (existing.status === 'processing') {
      log(
        `Skipping ${spec.title}: book ${existing.id} is marked processing. ` +
          'If that is stale, re-run with --force.',
      )
      return { ok: false, bookId: existing.id, skipped: true }
    } else if (existing.status === 'error') {
      if (!options.retryFailed) {
        log(`Skipping ${spec.title}: previous import failed. Re-run without --skip-errors to retry.`)
        return { ok: false, bookId: existing.id, skipped: true }
      }
      const reusableKind = existing.file_path ? kindFromFilename(existing.file_path) : null
      if (existing.file_path && existsSync(existing.file_path) && reusableKind) {
        bookId = existing.id
        filePath = existing.file_path
        kind = reusableKind
        setStatus(bookId, 'processing', 'Retrying with the existing downloaded file…')
        log(`Book ${bookId}: retrying with existing file ${filePath}`)
      } else {
        log(`Deleting failed book ${existing.id} before retrying ${spec.title}…`)
        deleteBook(existing)
      }
    }
  }

  if (!bookId) {
    bookId = createBook(owner, spec)
    log(`Book ${bookId}: ${spec.title}`)
  }

  let tempPath = null
  const started = Date.now()
  try {
    if (!filePath) {
      log(`Book ${bookId}: downloading…`)
      const downloaded = await downloadWithRetry(spec, bookId)
      tempPath = downloaded.tempPath
      const dest = join(UPLOAD_DIR, `${bookId}-${safeFilename(downloaded.filename)}`)
      renameSync(tempPath, dest)
      tempPath = null
      filePath = dest
      kind = downloaded.kind
      // Keep the catalog URL for stable de-duplication. The final redirect URL
      // is only logged; storing it made later runs think the book was new.
      db.prepare('UPDATE books SET file_path = ?, source_url = ? WHERE id = ?').run(
        dest,
        spec.url,
        bookId,
      )
      const digest = await sha256File(dest)
      log(
        `Book ${bookId}: downloaded ${formatBytes(downloaded.bytes)} ` +
          `(${kind}, ${downloaded.filename}, sha256 ${digest.slice(0, 16)}…)`,
      )
      log(`Book ${bookId}: final URL ${downloaded.finalUrl}`)
    }

    let lastProgress = 0
    const stats = await ingestBook(bookId, filePath, kind, {
      ocr: true,
      onOcrProgress: (done, total) => {
        const now = Date.now()
        if (now - lastProgress < 2000 && done < total) return
        lastProgress = now
        const detail = `OCR ${done}/${total} pages…`
        setStatus(bookId, 'processing', detail)
        log(`Book ${bookId}: ${detail}`)
      },
    })
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    log(
      `Book ${bookId}: ready in ${elapsed}s — ${stats.chapterCount} chapters, ` +
        `${stats.chunkCount} chunks, ${stats.extraction.textPages} text pages, ` +
        `${stats.extraction.ocrPages} OCR pages`,
    )
    return { ok: true, bookId, skipped: false }
  } catch (error) {
    if (tempPath && existsSync(tempPath)) {
      try {
        unlinkSync(tempPath)
      } catch {
        /* best effort */
      }
    }
    const detail = error instanceof Error ? error.message : String(error)
    setStatus(bookId, 'error', detail)
    log(`Book ${bookId}: FAILED — ${detail}`)
    return { ok: false, bookId, skipped: false }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }
  if (options.list) {
    console.log('Bundled Class 9 science catalog:')
    for (const spec of BOOKS) {
      console.log(`  ${spec.key.padEnd(10)} ${spec.subject.padEnd(18)} ${spec.title}`)
    }
    return
  }
  if (options.check) {
    const checks = reportTools()
    process.exitCode = checks.ok ? 0 : 1
    return
  }

  const checks = reportTools()
  if (!checks.ok) {
    fail('Required PDF/OCR tools are missing; install them or run `pnpm ocr:install` first.')
    process.exitCode = 1
    return
  }

  if (options.dpi) {
    const dpi = Number(options.dpi)
    if (!Number.isFinite(dpi) || dpi < 100 || dpi > 500) {
      fail('--dpi must be a number between 100 and 500.')
      process.exitCode = 2
      return
    }
    process.env.TPG_OCR_DPI = String(Math.round(dpi))
  }
  if (options.concurrency) {
    const concurrency = Number(options.concurrency)
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      fail('--concurrency must be an integer between 1 and 8.')
      process.exitCode = 2
      return
    }
    process.env.TPG_OCR_CONCURRENCY = String(concurrency)
  }
  process.env.TPG_OCR_CONCURRENCY ??= '2'

  const selected = BOOKS.filter((book) => !options.only || options.only.has(book.key))
  if (selected.length === 0) {
    fail(
      `No books matched --only=${[...(options.only ?? [])].join(',')}. ` +
        `Known keys: ${BOOKS.map((book) => book.key).join(', ')}.`,
    )
    process.exitCode = 2
    return
  }

  if (options.dryRun) {
    console.log('Dry run — no files or database rows will be changed.')
    for (const spec of selected) {
      console.log(`  ${spec.key.padEnd(10)} ${spec.title}`)
    }
    return
  }

  migrate()
  const ownerEmail = options.owner || process.env.TPG_OWNER_EMAIL || null
  const owner = findOwner(ownerEmail)
  log(`Owner: ${owner.email} (user ${owner.id})`)
  log(
    `OCR: ${checks.ocr.version ?? 'available'} (${checks.ocr.source}), ` +
      `DPI ${process.env.TPG_OCR_DPI ?? '200'}, concurrency ${process.env.TPG_OCR_CONCURRENCY}`,
  )

  const results = []
  for (const spec of selected) {
    results.push(await importBook(owner, spec, options))
  }

  log('--- Summary ---')
  for (const result of results) {
    printSummary(summary(result.bookId))
  }
  const failed = results.filter((result) => !result.ok).length
  const skipped = results.filter((result) => result.skipped).length
  log(`Done: ${results.length - failed} succeeded, ${failed} failed, ${skipped} skipped.`)
  process.exitCode = failed > 0 ? 1 : 0
}

main().catch((error) => {
  fail(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
})
