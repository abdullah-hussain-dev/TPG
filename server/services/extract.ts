/**
 * Text extraction from uploaded textbooks.
 *
 * - PDF: `pdftotext` (poppler) — already present on this system. Pages are
 *   separated by form-feed characters, giving real page numbers for citations.
 * - DOCX: mammoth (pure JS).
 * - TXT: read directly.
 *
 * This service never fabricates content — if a PDF has no text layer
 * (scanned book), we report that honestly instead of inventing text.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import mammoth from 'mammoth'

const execFileAsync = promisify(execFile)

export type BookKind = 'pdf' | 'docx' | 'txt'

export interface ExtractedPage {
  /** 1-based page number for PDFs; null for DOCX/TXT (no page concept). */
  page: number | null
  text: string
}

export function kindFromFilename(name: string): BookKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.docx')) return 'docx'
  if (lower.endsWith('.txt')) return 'txt'
  return null
}

export async function extractPages(filePath: string, kind: BookKind): Promise<ExtractedPage[]> {
  switch (kind) {
    case 'pdf': {
      // -enc UTF-8 keeps Unicode; output goes to stdout, pages split on \f.
      const { stdout } = await execFileAsync(
        'pdftotext',
        ['-enc', 'UTF-8', filePath, '-'],
        { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
      )
      const rawPages = stdout.split('\f')
      // pdftotext usually emits a trailing empty page after the last \f.
      while (rawPages.length > 0 && rawPages[rawPages.length - 1].trim() === '') rawPages.pop()
      return rawPages.map((text, i) => ({ page: i + 1, text }))
    }
    case 'docx': {
      const { value } = await mammoth.extractRawText({ path: filePath })
      return [{ page: null, text: value }]
    }
    case 'txt': {
      const text = await readFile(filePath, 'utf8')
      return [{ page: null, text }]
    }
  }
}

/** True when every extracted page is blank — typically a scanned PDF without OCR. */
export function hasNoTextLayer(pages: ExtractedPage[]): boolean {
  return pages.every((p) => p.text.trim().length === 0)
}
