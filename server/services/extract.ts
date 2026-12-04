/**
 * Text extraction from uploaded textbooks.
 *
 * - PDF: `pdftotext` (poppler) first. Pages with no real text layer are
 *   optionally OCR'd with local Tesseract, so scanned books still import.
 * - DOCX: mammoth (pure JS).
 * - TXT: read directly.
 *
 * This service never fabricates content. It records which pages came from OCR
 * and leaves a warning so the UI can tell the teacher that OCR can be wrong.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import mammoth from 'mammoth'
import { ocrInfo, ocrPdfPages } from './ocr.ts'

const execFileAsync = promisify(execFile)

export type BookKind = 'pdf' | 'docx' | 'txt'
export type ExtractionMethod = 'text' | 'ocr' | 'mixed' | 'docx' | 'txt'

export interface ExtractedPage {
  /** 1-based page number for PDFs; null for DOCX/TXT (no page concept). */
  page: number | null
  text: string
  source?: 'text' | 'ocr' | 'empty'
}

export interface ExtractionResult {
  pages: ExtractedPage[]
  method: ExtractionMethod
  totalPages: number
  textPages: number
  ocrPages: number
  ocrFailedPages: number
  needsOcr: boolean
  warnings: string[]
}

export interface ExtractOptions {
  /** Set false to inspect the text layer without running OCR. */
  ocr?: boolean
  onOcrProgress?: (done: number, total: number) => void
}

export function kindFromFilename(name: string): BookKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.docx')) return 'docx'
  if (lower.endsWith('.txt')) return 'txt'
  return null
}

// Watermark fragments produced by the official PCTB PDFs. They are split into
// separate lines by pdftotext ("N" / "ot" / "PC r" / "TB al" / "e", etc.).
const WM_FRAGMENTS = new Set([
  'N', 'ot', 'f', 'o', 'PC', 'r', 'S', 'TB', 'al', 'e', 's',
  'PC r', 'PC rf o', 'TB al', 'TB alS', 'TB al s',
  'W', 'eb', 've', 'rs', 'io', 'n', 'of', 'te', 'xt', 'bo', 'ok',
  'Not', 'for', 'Sale', 'PCTB', 'Web', 'version', 'textbook',
])

const WM_STRONG = new Set([
  'PC', 'TB', 'PCTB', 'PC r', 'PC rf o', 'TB al', 'TB alS', 'TB al s',
  'Not', 'Sale', 'Web', 'version', 'textbook',
])

/**
 * Remove the "Not for Sale — PCTB" / "Web version of PCTB textbook"
 * watermarks without touching normal prose. Fragments are only removed when a
 * cluster of them appears together with a strong watermark token.
 */
export function cleanPageText(raw: string): string {
  const lines = raw.replace(/\u00a0/g, ' ').split('\n')
  const tokenIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (WM_FRAGMENTS.has(lines[i].trim())) tokenIndices.push(i)
  }

  const remove = new Set<number>()
  for (const i of tokenIndices) {
    const cluster = tokenIndices.filter((j) => Math.abs(j - i) <= 14)
    if (cluster.length < 4) continue
    if (!cluster.some((j) => WM_STRONG.has(lines[j].trim()))) continue
    for (const j of cluster) remove.add(j)
  }

  const kept = lines.filter((line, i) => {
    if (remove.has(i)) return false
    const t = line.trim()
    if (/^not\s+for\s+sale\b/i.test(t)) return false
    if (/^web\s+version\s+of\s+pctb\s+textbook$/i.test(t)) return false
    return true
  })

  // A lone number at the top or bottom is the printed page number, not content.
  const nonEmpty = kept
    .map((line, index) => ({ line: line.trim(), index }))
    .filter((x) => x.line.length > 0)
  if (nonEmpty.length > 0 && /^\d{1,3}$/.test(nonEmpty[0].line)) kept[nonEmpty[0].index] = ''
  if (nonEmpty.length > 1 && /^\d{1,3}$/.test(nonEmpty[nonEmpty.length - 1].line)) {
    kept[nonEmpty[nonEmpty.length - 1].index] = ''
  }

  return kept
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A page is "text" only when it has more than a watermark or page number. */
export function isUsableText(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim()
  if (compact.length < 25) return false
  const letters = (compact.match(/[A-Za-z]/g) ?? []).length
  return letters >= 10
}

async function extractPdfText(filePath: string): Promise<string[]> {
  // -enc UTF-8 keeps Unicode; output goes to stdout, pages split on \f.
  const { stdout } = await execFileAsync(
    'pdftotext',
    ['-enc', 'UTF-8', filePath, '-'],
    { maxBuffer: 128 * 1024 * 1024, timeout: 300_000 },
  )
  const rawPages = stdout.split('\f')
  // pdftotext usually emits a trailing empty page after the last \f.
  while (rawPages.length > 0 && rawPages[rawPages.length - 1].trim() === '') rawPages.pop()
  return rawPages
}

export async function extractPages(
  filePath: string,
  kind: BookKind,
  opts: ExtractOptions = {},
): Promise<ExtractionResult> {
  if (kind === 'docx') {
    const { value } = await mammoth.extractRawText({ path: filePath })
    const text = value.trim()
    return {
      pages: [{ page: null, text, source: text ? 'text' : 'empty' }],
      method: 'docx',
      totalPages: 1,
      textPages: text ? 1 : 0,
      ocrPages: 0,
      ocrFailedPages: 0,
      needsOcr: false,
      warnings: [],
    }
  }

  if (kind === 'txt') {
    const text = (await readFile(filePath, 'utf8')).trim()
    return {
      pages: [{ page: null, text, source: text ? 'text' : 'empty' }],
      method: 'txt',
      totalPages: 1,
      textPages: text ? 1 : 0,
      ocrPages: 0,
      ocrFailedPages: 0,
      needsOcr: false,
      warnings: [],
    }
  }

  const rawPages = await extractPdfText(filePath)
  const pages: ExtractedPage[] = rawPages.map((text, i) => {
    const cleaned = cleanPageText(text)
    return {
      page: i + 1,
      text: cleaned,
      source: isUsableText(cleaned) ? 'text' : 'empty',
    }
  })

  const needsOcrPages = pages
    .filter((p) => p.source === 'empty')
    .map((p) => p.page as number)
  const needsOcr = needsOcrPages.length > 0
  const warnings: string[] = []
  let ocrPages = 0
  let ocrFailedPages = 0

  if (needsOcr && opts.ocr !== false) {
    const info = ocrInfo()
    if (!info.available) {
      warnings.push(
        `${needsOcrPages.length} page(s) have no text layer and OCR is not installed. ` +
          'Run `pnpm ocr:install`, then re-import the book.',
      )
    } else {
      const results = await ocrPdfPages(filePath, needsOcrPages, {
        onProgress: opts.onOcrProgress,
      })
      for (const result of results) {
        const page = pages[result.page - 1]
        if (!page) continue
        const cleaned = cleanPageText(result.text)
        if (cleaned.length > 0) {
          page.text = cleaned
          page.source = 'ocr'
          ocrPages++
        } else {
          page.source = 'empty'
          ocrFailedPages++
        }
      }
      if (ocrFailedPages > 0) {
        warnings.push(`OCR returned no text for ${ocrFailedPages} page(s).`)
      }
    }
  }

  const textPages = pages.filter((p) => p.source === 'text').length
  const method: ExtractionMethod =
    ocrPages === 0 ? 'text' : textPages === 0 ? 'ocr' : 'mixed'

  return {
    pages,
    method,
    totalPages: pages.length,
    textPages,
    ocrPages,
    ocrFailedPages,
    needsOcr,
    warnings,
  }
}

/** True when every extracted page is blank — typically a scanned PDF without OCR. */
export function hasNoTextLayer(pages: ExtractedPage[]): boolean {
  return pages.every((p) => p.text.trim().length === 0)
}
