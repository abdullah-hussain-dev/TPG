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
 * cluster of them appears together with a strong watermark token, or when the
 * PDF's own font metadata identifies them as watermark text.
 */
export function cleanPageText(raw: string, watermarkFragments?: Set<string>): string {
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
    if (watermarkFragments && t.length > 0 && t.length <= 12 && watermarkFragments.has(t)) return false
    return true
  })

  // PDFs that put every list bullet on its own line create pages of "•"
  // noise. If there are several, drop the standalone markers; the list text
  // itself is kept.
  if (kept.filter((line) => /^[•·‣▪◦]$/.test(line.trim())).length >= 3) {
    for (let i = 0; i < kept.length; i++) {
      if (/^[•·‣▪◦]$/.test(kept[i].trim())) kept[i] = ''
    }
  }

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

async function pdfPageCount(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('pdfinfo', [filePath], {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 60_000,
    })
    const match = /^Pages:\s+(\d+)/m.exec(stdout)
    return match ? parseInt(match[1], 10) : null
  } catch {
    return null
  }
}

function getXmlAttr(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)
  return match ? match[1] : null
}

function decodeXml(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Add the watermark text and its likely pdftotext fragments. Rotated
 * watermarks are split at arbitrary points ("version" → "ve"/"rs"/"io"/"n"),
 * so short substrings and adjacent token pairs are included.
 */
function addWatermarkFragments(target: Set<string>, text: string): void {
  const clean = decodeXml(text)
  if (!clean) return
  target.add(clean)
  const tokens = clean.split(' ').filter(Boolean)
  for (const token of tokens) {
    target.add(token)
    const max = Math.min(3, token.length)
    for (let len = 1; len <= max; len++) {
      for (let start = 0; start + len <= token.length; start++) {
        target.add(token.slice(start, start + len))
      }
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 1; n <= 3 && i + n <= tokens.length; n++) {
      target.add(tokens.slice(i, i + n).join(' '))
    }
  }
}

/**
 * Read watermark text from the PDF's own font metadata. The official PCTB
 * files use a large, low-opacity font for the watermark, so this is more
 * precise than guessing from line fragments alone.
 */
export async function collectWatermarkFragments(filePath: string): Promise<Map<number, Set<string>>> {
  const byPage = new Map<number, Set<string>>()
  let xml: string
  try {
    const { stdout } = await execFileAsync(
      'pdftohtml',
      ['-xml', '-hidden', '-i', '-stdout', filePath],
      { maxBuffer: 256 * 1024 * 1024, timeout: 300_000 },
    )
    xml = stdout
  } catch {
    return byPage
  }

  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/g
  let pageMatch: RegExpExecArray | null
  let fallbackPage = 0

  // pdftohtml declares each font once for the whole document, then reuses the
  // id on later pages. Parse the font table globally, not per page.
  const fonts = new Map<string, { opacity: number }>()
  const fontRe = /<fontspec\b([^>]*)\/>/g
  let fontMatch: RegExpExecArray | null
  while ((fontMatch = fontRe.exec(xml)) !== null) {
    const id = getXmlAttr(fontMatch[1], 'id')
    if (!id) continue
    const opacity = Number(getXmlAttr(fontMatch[1], 'opacity') ?? 1)
    fonts.set(id, { opacity: Number.isFinite(opacity) ? opacity : 1 })
  }

  while ((pageMatch = pageRe.exec(xml)) !== null) {
    fallbackPage++
    const pageNumber = Number(getXmlAttr(pageMatch[1], 'number') ?? fallbackPage)
    const body = pageMatch[2]

    const fragments = new Set<string>()
    const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/g
    let textMatch: RegExpExecArray | null
    while ((textMatch = textRe.exec(body)) !== null) {
      const fontId = getXmlAttr(textMatch[1], 'font')
      const content = decodeXml(textMatch[2])
      if (!content) continue
      const font = fontId ? fonts.get(fontId) : undefined
      const looksLikeWatermark = /not\s+for\s+sale|pctb|web\s+version/i.test(content)
      if ((font && font.opacity <= 0.5) || looksLikeWatermark) {
        addWatermarkFragments(fragments, content)
      }
    }
    if (fragments.size > 0) byPage.set(pageNumber, fragments)
  }
  return byPage
}

async function extractPdfText(filePath: string): Promise<string[]> {
  const pageCount = await pdfPageCount(filePath)
  let rawPages: string[] = []
  try {
    // -enc UTF-8 keeps Unicode; output goes to stdout, pages split on \f.
    const { stdout } = await execFileAsync(
      'pdftotext',
      ['-enc', 'UTF-8', filePath, '-'],
      { maxBuffer: 128 * 1024 * 1024, timeout: 300_000 },
    )
    rawPages = stdout.split('\f')
    if (rawPages.length > 0 && rawPages[rawPages.length - 1].trim() === '') rawPages.pop()
  } catch {
    rawPages = []
  }

  // A scanned PDF can yield no text at all; pdfinfo still tells us how many
  // pages need OCR, so never collapse it to an empty book.
  if (pageCount !== null) {
    if (rawPages.length < pageCount) {
      rawPages = rawPages.concat(Array(pageCount - rawPages.length).fill(''))
    } else if (rawPages.length > pageCount) {
      rawPages = rawPages.slice(0, pageCount)
    }
  }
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

  const [rawPages, watermarks] = await Promise.all([
    extractPdfText(filePath),
    collectWatermarkFragments(filePath),
  ])
  const pages: ExtractedPage[] = rawPages.map((text, i) => {
    const cleaned = cleanPageText(text, watermarks.get(i + 1))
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
        const cleaned = cleanPageText(result.text, watermarks.get(result.page))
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
