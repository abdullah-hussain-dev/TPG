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
          !OUTCOME_VERB_RE.test(line) &&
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

export interface TocEntry {
  number: number
  title: string
  printedPage: number | null
  style?: 'chapter' | 'numbered'
}

/** Drop OCR/watermark crumbs that cling to a TOC title, e.g. "Logic Pw)". */
function cleanTocTitle(raw: string): string {
  const tokens = raw
    .replace(/\s+/g, ' ')
    .replace(/\s*[|¦]+\s*$/g, '')
    .trim()
    .split(' ')
    .filter(Boolean)
  while (tokens.length > 1) {
    const last = tokens[tokens.length - 1]
    const hasLower = /[a-z]/.test(last)
    const hasUpper = /[A-Z]/.test(last)
    const hasSymbol = /[^A-Za-z0-9]/.test(last)
    const mixedCaseCrumb = last.length <= 3 && hasLower && hasUpper
    if (hasSymbol || mixedCaseCrumb || (!hasLower && last.length <= 3)) tokens.pop()
    else break
  }
  return tokens.join(' ').slice(0, 120)
}

function parseTocLine(raw: string): TocEntry | null {
  const line = raw.trim().replace(/^[\s•·‣▪◦—–-]+/, '')
  if (line.length < 4 || line.length > 160) return null

  // "Chapter 3- Chemical Bonding" or "Chapter 6- BIOMOLECULES 89".
  const chapterMatch = /^(?:chapter|unit)\s+(\d{1,2})\s*[-–—:.)]?\s*(.+)$/i.exec(line)
  if (chapterMatch) {
    const number = parseInt(chapterMatch[1], 10)
    let title = chapterMatch[2].trim()
    let printedPage: number | null = null
    const pageAtEnd = /\s+(\d{1,3})\s*[)\]|¦]*\s*$/.exec(title)
    if (pageAtEnd) {
      printedPage = parseInt(pageAtEnd[1], 10)
      title = title.slice(0, pageAtEnd.index).trim()
    }
    title = cleanTocTitle(title)
    if (number < 1 || number > 50) return null
    if (title.length < 3 || !/[A-Za-z]{3,}/.test(title)) return null
    return {
      number,
      title,
      printedPage:
        printedPage !== null && printedPage >= 1 && printedPage <= 500 ? printedPage : null,
      style: 'chapter',
    }
  }

  // "1 | Digital Systems 52" / "3 .......... 45"
  const withLeaders = /^(\d{1,2})\s*[|.)\-:]?\s+(.+?)\s*\.{2,}\s*(\d{1,3})\s*$/.exec(line)
  const plain = /^(\d{1,2})\s*[|.)\-:]?\s+(.+?)\s+(\d{1,3})\s*$/.exec(line)
  const match = withLeaders ?? plain
  if (!match) return null

  const number = parseInt(match[1], 10)
  const title = cleanTocTitle(match[2])
  const printedPage = parseInt(match[3], 10)
  if (!Number.isInteger(number) || number < 1 || number > 50) return null
  if (title.length < 3 || !/^[A-Za-z]/.test(title)) return null
  if (/^(unit|chapter|topic|page|contents?)$/i.test(title)) return null
  if (!Number.isInteger(printedPage) || printedPage < 1 || printedPage > 500) return null
  return { number, title, printedPage, style: 'numbered' }
}

export function findToc(pages: ExtractedPage[]): { entries: TocEntry[]; tocPages: number[] } {
  const entries: TocEntry[] = []
  const tocPages: number[] = []
  const seen = new Set<number>()

  function addFromPage(page: ExtractedPage): number {
    const lines = page.text.split('\n').map((l) => l.trim()).filter(Boolean)
    // Chapter-style rows claim their numbers first; a stray numbered row such
    // as "4 3.4- Cell Specialization 50" must not shadow "Chapter 4".
    const parsed = lines
      .map(parseTocLine)
      .filter((entry): entry is TocEntry => entry !== null)
      .sort((a, b) => (a.style === 'chapter' ? 0 : 1) - (b.style === 'chapter' ? 0 : 1))
    let added = 0
    for (const entry of parsed) {
      if (seen.has(entry.number)) continue
      seen.add(entry.number)
      entries.push(entry)
      added++
    }
    if (added > 0 && page.page !== null) tocPages.push(page.page)
    return added
  }

  // Start at the first real "Contents" heading and read at most three
  // contiguous pages. Scanning the whole book for the word "content" would
  // misread ordinary prose as a table of contents.
  const headerIndex = pages.findIndex((page) => {
    const lines = page.text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 20)
    return lines.some((line) => /^(table\s+of\s+)?contents?\b/i.test(line))
  })
  if (headerIndex >= 0) {
    for (let i = headerIndex; i < pages.length && i < headerIndex + 3; i++) {
      const added = addFromPage(pages[i])
      if (added === 0) break
    }
  }

  // Sometimes OCR misses the "Contents" header; accept a page with several
  // chapter/page entries as a table of contents.
  if (entries.length < 3) {
    for (const page of pages) {
      if (page.page !== null && tocPages.includes(page.page)) continue
      const lines = page.text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 80)
      const parsed = lines.map(parseTocLine).filter((x): x is TocEntry => x !== null)
      if (parsed.length < 4) continue
      const inOrder = parsed.every((entry, i) => {
        if (i === 0) return true
        const prev = parsed[i - 1]
        if (entry.printedPage === null || prev.printedPage === null) return false
        return entry.number > prev.number && entry.printedPage >= prev.printedPage
      })
      if (!inOrder) continue
      for (const entry of parsed) {
        if (seen.has(entry.number)) continue
        seen.add(entry.number)
        entries.push(entry)
      }
      if (page.page !== null) tocPages.push(page.page)
      break
    }
  }

  // Books like the Biology one use "Chapter N- Title" TOC lines. Prefer those
  // over unrelated numbered rows such as "24- History of Classification 25".
  const chapterStyle = entries.filter((entry) => entry.style === 'chapter')
  return {
    entries: chapterStyle.length >= 3 ? chapterStyle : entries,
    tocPages,
  }
}

export function findContentOffset(pages: ExtractedPage[], entries: TocEntry[], tocPages: number[]): number {
  // Without a printed page for the first chapter there is no reliable anchor;
  // fall back to the chapter-openers' own page numbers instead of inventing an
  // offset from a later entry.
  const firstPrinted = entries[0]?.printedPage
  if (firstPrinted === null || firstPrinted === undefined) return 0
  const afterToc = (tocPages.length > 0 ? Math.max(...tocPages) : 0) + 1
  const end = Math.min(pages.length, afterToc + 15)

  for (let pageNumber = afterToc; pageNumber <= end; pageNumber++) {
    const text = pages[pageNumber - 1]?.text ?? ''
    if (text.length < 250) continue
    const marker =
      /student\s+learning\s+outcomes?|learning\s+outcomes?|after\s+studying\s+this\s+(chapter|unit)|by\s+the\s+end\s+of\s+this\s+(chapter|unit)/i.test(
        text,
      )
    const score = text
      .split('\n')
      .slice(0, 80)
      .filter((line) => OUTCOME_VERB_RE.test(line.replace(/^[•\-–—*\s]+/, ''))).length
    if (marker || score >= 4) return Math.max(0, pageNumber - firstPrinted)
  }
  return Math.max(0, afterToc + 1 - firstPrinted)
}

function pageLooksLikeOpener(text: string, title: string): boolean {
  if (!text) return false
  if (/student\s+learning\s+outcomes?|learning\s+outcomes?|after\s+studying\s+this\s+(chapter|unit)|by\s+the\s+end\s+of\s+this\s+(chapter|unit)/i.test(text)) {
    return true
  }
  const words = title.toLowerCase().split(/\s+/).filter((w) => w.length >= 4).slice(0, 3)
  if (words.length === 0) return false
  const lower = text.toLowerCase()
  return words.filter((word) => lower.includes(word)).length >= 2
}

function buildTocChapters(
  pages: ExtractedPage[],
  heuristic: DetectedChapter[],
): DetectedChapter[] | null {
  const { entries, tocPages } = findToc(pages)
  if (entries.length < 3) return null

  let offset = findContentOffset(pages, entries, tocPages)
  // If the first chapter has no printed page in the TOC, anchor the offset on
  // chapters that both the TOC and a chapter opener know about. Use the median
  // candidate because OCR occasionally misreads a printed page number.
  if (offset === 0 && entries[0]?.printedPage === null) {
    const candidates: number[] = []
    for (const entry of entries) {
      if (entry.printedPage === null) continue
      const match = heuristic.find((chapter) => chapter.number === entry.number)
      if (match?.page == null) continue
      const candidate = match.page - entry.printedPage
      if (candidate >= -10 && candidate <= 100) candidates.push(candidate)
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => a - b)
      offset = candidates[Math.floor(candidates.length / 2)]
    }
  }
  const chapters: DetectedChapter[] = []

  for (const entry of entries) {
    const match = heuristic.find((chapter) => chapter.number === entry.number)
    let page: number | null = match?.page ?? null

    // OCR sometimes splits a TOC title ("THECELL") or drops part of it
    // ("CYCLE", "PLANT PHYSIOLOG"); prefer the matching heading from the
    // chapter opener when it only adds a few characters or words.
    let title = entry.title
    if (match?.title) {
      const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
      const extraChars = compact(match.title).length - compact(title).length
      const extraWords = match.title.split(/\s+/).length - title.split(/\s+/).length
      if (
        compact(match.title).includes(compact(title)) &&
        extraChars >= 0 &&
        extraChars <= 12 &&
        extraWords <= 3 &&
        (extraChars > 0 || extraWords > 0)
      ) {
        title = match.title
      }
    }

    if (page === null && entry.printedPage !== null) {
      const expected = entry.printedPage + offset
      if (expected >= 1 && expected <= pages.length) {
        // Prefer a nearby page that looks like a chapter opener.
        const candidates = [0, -1, 1, -2, 2]
        const refined = candidates
          .map((delta) => expected + delta)
          .find((candidate) => candidate >= 1 && candidate <= pages.length && pageLooksLikeOpener(pages[candidate - 1].text, entry.title))
        page = refined ?? expected
      }
    }
    chapters.push({
      number: entry.number,
      title,
      page,
      rawLine: match?.rawLine ?? '',
      headingLines: match?.headingLines ?? [],
    })
  }

  // Keep heuristic chapters that the TOC omitted (e.g. an appendix heading).
  for (const chapter of heuristic) {
    if (chapter.number !== null && chapters.some((c) => c.number === chapter.number)) continue
    chapters.push(chapter)
  }

  chapters.sort((a, b) => {
    const pa = a.page ?? Number.MAX_SAFE_INTEGER
    const pb = b.page ?? Number.MAX_SAFE_INTEGER
    return pa - pb
  })
  return chapters
}

export function detectHeuristicChapters(pages: ExtractedPage[]): DetectedChapter[] {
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
        // Require a learning-outcomes marker so an answers-table row such as
        // "Unit 1  10" is not mistaken for a chapter opener.
        if (/^(chapter|unit|lesson|part|section)\s+\S+$/i.test(hit.title)) {
          const nearby = lines.slice(i, Math.min(limit, i + 20))
          if (!nearby.some((l) => STOP_RE.test(l.trim()))) {
            i++
            continue
          }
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

/**
 * Detect chapters by combining heading heuristics with a table of contents
 * when one is present. The TOC supplies exact titles and printed page numbers;
 * heuristics supply PDF page numbers. Neither is treated as authoritative.
 */
export function detectChapters(pages: ExtractedPage[]): DetectedChapter[] {
  const heuristic = detectHeuristicChapters(pages)
  return buildTocChapters(pages, heuristic) ?? heuristic
}
