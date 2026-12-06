/**
 * Heuristic chapter detection from extracted text.
 *
 * This is deliberately conservative: it only claims a chapter when a line
 * plainly reads like a heading ("Chapter 3", "Unit 12: ...", "Lesson 5",
 * "Chapter VII") or when a textbook uses a split heading:
 *
 *     UNIT
 *     2
 *     Number Systems
 *     Student Learning Outcomes
 *
 * Every detected chapter is editable afterwards — heuristics assist, the
 * teacher stays in charge. No chapter is invented that isn't in the text.
 */
import type { ExtractedPage } from './extract.ts'

export interface DetectedChapter {
  number: number | null
  title: string
  page: number | null
  /** First line of the heading, used to split page text at heading boundaries. */
  rawLine: string
  /** All heading lines, in order (for split headings). */
  headingLines?: string[]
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
  /^\s*(chapter|unit|lesson|part|section)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,3}|[ivxlcdm]{1,7})\b[\s.:–—\-]*(.*)$/i

const SPLIT_HEADING_RE = /^\s*(chapter|unit|lesson|part|section)\s*[:.\-–—]?\s*$/i

const STOP_RE =
  /^(student\s+learning\s+outcomes?|learning\s+outcomes?|by\s+the\s+end\s+of\s+this\s+(chapter|unit)|contents?|table\s+of\s+contents|after\s+studying\s+this\s+(chapter|unit))\b/i

const OUTCOME_VERB_RE =
  /^(define|explain|describe|understand|identify|compare|discuss|apply|analy[sz]e|demonstrate|recognize|list|state|calculate|solve|use|construct|illustrate|differentiate|distinguish|classify|summari[sz]e|outline|interpret|predict|evaluate)\b/i

const FRONT_MATTER_RE =
  /^(authors?|preface|acknowledg(e)?ments?|foreword|dedication|title|copyright|table of contents|contents|about the authors?)\b/i

function parseNumberToken(token: string): number | null {
  const clean = token.trim().toLowerCase().replace(/[.:)\-–—]+$/, '')
  if (/^\d{1,3}$/.test(clean)) {
    const n = parseInt(clean, 10)
    return n > 0 ? n : null
  }
  return NUM_WORDS[clean] ?? ROMAN[clean] ?? null
}

function parseHeadingLine(line: string): DetectedChapter | null {
  if (line.length > 90) return null
  // Skip table-of-contents lines ("Chapter 3 .......... 45").
  if (/\.{3,}/.test(line) || /_{3,}/.test(line)) return null
  const m = HEADING_RE.exec(line)
  if (!m) return null

  const number = parseNumberToken(m[2])
  let title = (m[3] ?? '').replace(/[\s.:–—\-]+$/, '').trim()
  if (title.length === 0) title = `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}`

  // Guard against prose that happens to start with "Unit 2 ...".
  if (title.length > 100) return null
  if (title.split(/\s+/).length > 14) return null
  if (/^[a-z]/.test(title) && line.length > 35) return null
  if (/[,;]$/.test(title)) return null

  return { number, title: title.slice(0, 120), page: null, rawLine: line }
}

/** Single-line detector used by the DOCX/TXT chunk splitter. */
export function detectHeadingInLine(line: string): DetectedChapter | null {
  const trimmed = line.trim()
  const hit = parseHeadingLine(trimmed)
  if (!hit) return null
  return { ...hit, page: null, rawLine: trimmed, headingLines: [trimmed] }
}

function isTocPage(lines: string[]): boolean {
  if (lines.slice(0, 15).some((l) => /^(table\s+of\s+)?contents$/i.test(l.trim()))) return true
  return lines.filter((l) => /\.{3,}\s*\d+\s*$/.test(l)).length >= 3
}

function collectTitle(
  lines: string[],
  start: number,
  limit: number,
): { title: string; end: number } {
  const parts: string[] = []
  let end = start - 1
  for (let j = start; j < limit && parts.length < 3; j++) {
    const t = lines[j].trim()
    if (!t) continue
    if (STOP_RE.test(t)) break
    if (/^[•\-–—*]/.test(t)) break
    if (/^\d{1,3}[.)]?\s*$/.test(t)) continue // page number between heading lines
    if (/^\d+[.)]\s/.test(t)) break // numbered list, not a title
    if (t.length > 90) break
    if (parts.length === 0 && /[.;:]$/.test(t) && !/\?$/.test(t)) break
    parts.push(t)
    end = j
    if (t.length >= 30) break
  }
  const title = parts.join(' ').replace(/\s+/g, ' ').trim()
  return { title: title.slice(0, 120), end }
}

function splitHeading(
  lines: string[],
  index: number,
  limit: number,
): { number: number; title: string; end: number } | null {
  if (!SPLIT_HEADING_RE.test(lines[index])) return null
  const numberLine = lines[index + 1]
  if (!numberLine || numberLine.length > 20) return null
  const number = parseNumberToken(numberLine)
  if (number === null || number > 50) return null

  // The unit opener must contain a learning-outcomes marker; this avoids
  // mistaking a running "UNIT / 2" header for a new chapter.
  const nearby = lines.slice(index + 2, Math.min(limit, index + 18))
  if (!nearby.some((l) => STOP_RE.test(l.trim()))) return null

  const { title, end } = collectTitle(lines, index + 2, limit)
  if (!title) return null
  return { number, title, end }
}

/**
 * If OCR missed a "UNIT 1" heading, recover the first chapter from a textbook
 * opener: a short title followed by a learning-outcomes list. This only runs
 * when chapter 1 is missing and only before the first numbered chapter.
 */
function fallbackFirstChapter(pages: ExtractedPage[], found: DetectedChapter[]): DetectedChapter | null {
  if (found.some((chapter) => chapter.number === 1)) return null
  const firstNumbered = found.find((chapter) => chapter.number !== null)
  const cutoff = firstNumbered ? (firstNumbered.page ?? pages.length) : pages.length + 1

  for (const page of pages) {
    if (page.page === null || page.page >= cutoff) continue
    const text = page.text.trim()
    if (text.length < 300) continue
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
    if (lines.length === 0) continue

    const title = lines
      .slice(0, 4)
      .find(
        (line) =>
          line.length >= 3 &&
          line.length <= 90 &&
          /^[A-Z]/.test(line) &&
          !/^[•\-–—*0-9]/.test(line) &&
          !FRONT_MATTER_RE.test(line) &&
          !STOP_RE.test(line) &&
          !/[.;:]$/.test(line),
      )
    if (!title) continue

    const outcomeScore = lines
      .slice(0, 80)
      .filter((line) => OUTCOME_VERB_RE.test(line.replace(/^[•\-–—*\s]+/, '')))
      .length
    const hasOutcomeMarker = /student\s+learning\s+outcomes?|learning\s+outcomes?|by\s+the\s+end\s+of\s+this\s+(chapter|unit)/i.test(
      text,
    )
    if (!hasOutcomeMarker && outcomeScore < 4) continue

    return {
      number: 1,
      title,
      page: page.page,
      rawLine: title,
      headingLines: [title],
    }
  }
  return null
}

export function detectChapters(pages: ExtractedPage[]): DetectedChapter[] {
  const found: DetectedChapter[] = []

  for (const p of pages) {
    if (!p.text.trim()) continue
    const lines = p.text.split('\n').map((l) => l.trim()).filter(Boolean)
    if (isTocPage(lines)) continue
    const limit = Math.min(lines.length, 80)

    let i = 0
    while (i < limit) {
      const line = lines[i]

      const hit = parseHeadingLine(line)
      if (hit) {
        let end = i
        // "UNIT 2" with no title on the same line: take the next short lines.
        if (/^(chapter|unit|lesson|part|section)\s+\S+$/i.test(hit.title)) {
          const collected = collectTitle(lines, i + 1, limit)
          if (collected.title) {
            hit.title = collected.title
            end = collected.end
          }
        }
        if (!found.some((f) => f.number !== null && f.number === hit.number)) {
          found.push({
            ...hit,
            page: p.page,
            rawLine: line,
            headingLines: lines.slice(i, end + 1),
          })
        }
        i = end + 1
        continue
      }

      const split = splitHeading(lines, i, limit)
      if (split) {
        if (!found.some((f) => f.number !== null && f.number === split.number)) {
          found.push({
            number: split.number,
            title: split.title,
            page: p.page,
            rawLine: line,
            headingLines: lines.slice(i, split.end + 1),
          })
        }
        i = split.end + 1
        continue
      }

      i++
    }
  }

  const fallback = fallbackFirstChapter(pages, found)
  if (fallback) found.push(fallback)
  found.sort((a, b) => {
    const pa = a.page ?? Number.MAX_SAFE_INTEGER
    const pb = b.page ?? Number.MAX_SAFE_INTEGER
    return pa - pb
  })
  return found
}
