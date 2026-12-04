/**
 * Heuristic chapter detection from extracted text.
 *
 * This is deliberately conservative: it only claims a chapter when a line
 * plainly reads like a heading ("Chapter 3", "Unit 12: ...", "Lesson 5",
 * "Chapter VII"). Every detected chapter is editable afterwards — heuristics
 * assist, the teacher stays in charge. No chapter is invented that isn't in
 * the text.
 */
import type { ExtractedPage } from './extract.ts'

export interface DetectedChapter {
  number: number | null
  title: string
  page: number | null
  /** The original heading line, used to split page text at heading boundaries. */
  rawLine: string
}

const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
}

const ROMAN: Record<string, number> = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
  xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18,
  xix: 19, xx: 20, xxv: 25, xxx: 30, xl: 40, l: 50, lx: 60, lxx: 70,
  lxxx: 80, xc: 90, c: 100,
}

const HEADING_RE =
  /^\s*(chapter|unit|lesson|part|section)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,3}|[ivxlcdm]{1,7})\b[\s.:–——-]*(.*)$/i

function parseHeadingLine(line: string): DetectedChapter | null {
  if (line.length > 90) return null
  // Skip table-of-contents lines ("Chapter 3 .......... 45").
  if (/\.{3,}/.test(line) || /_{3,}/.test(line)) return null
  const m = HEADING_RE.exec(line)
  if (!m) return null
  const word = m[2].toLowerCase()
  const number = /^\d+$/.test(word)
    ? parseInt(word, 10)
    : NUM_WORDS[word] ?? ROMAN[word] ?? null
  let title = (m[3] ?? '').replace(/[\s.:–——-]+$/, '').trim()
  if (title.length === 0) title = `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}`
  return { number, title: title.slice(0, 120), page: null, rawLine: line }
}

export function detectChapters(pages: ExtractedPage[]): DetectedChapter[] {
  const found: DetectedChapter[] = []
  let lastNumber: number | null = null

  for (const p of pages) {
    const lines = p.text.split('\n')
    let scanned = 0
    for (const raw of lines) {
      const line = raw.trim()
      if (line.length === 0) continue
      scanned++
      if (scanned > 40) break // headings live near the top; body text is prose
      const hit = parseHeadingLine(line)
      if (!hit) continue
      // Ignore repeats of the same chapter number (running headers).
      if (hit.number !== null && hit.number === lastNumber) continue
      found.push({ ...hit, page: p.page, rawLine: line })
      lastNumber = hit.number
    }
  }
  return found
}
