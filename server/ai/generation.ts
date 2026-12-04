/**
 * Source-grounded question generation.
 *
 * Two engines:
 *  - AI: sends only retrieved textbook excerpts to the configured provider and
 *    validates every returned question. A source reference is kept only when it
 *    points to a page/chapter actually present in the retrieved excerpts.
 *  - Rules: builds cloze/short questions directly from textbook sentences.
 *    Fully offline, no model required. Never invents content.
 */
import { db } from '../db/index.ts'
import type { ResolvedAIConfig } from './providers.ts'
import { aiChat } from './providers.ts'
import type { ChatMessage } from './providers.ts'

export const GEN_TYPES = [
  'mcq', 'short', 'long', 'fill_blank', 'true_false', 'definition', 'numerical', 'structured',
] as const
export type GenType = (typeof GEN_TYPES)[number]

export interface SourceChunk {
  id: number
  chapterId: number | null
  chapterNumber: number | null
  chapterTitle: string | null
  page: number | null
  text: string
}

export interface DraftQuestion {
  type: GenType
  text: string
  options: string[] | null
  answer: string | null
  explanation: string | null
  difficulty: 'easy' | 'medium' | 'hard'
  marks: number
  sourceRef: string | null
}

export interface BookMeta {
  id: number
  title: string
  subject: string | null
  classLevel: string | null
  board: string | null
}

// ---------------- Retrieval ----------------

function evenSample<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list
  const out: T[] = []
  const step = (list.length - 1) / (n - 1 || 1)
  for (let i = 0; i < n; i++) out.push(list[Math.round(i * step)])
  return out
}

/**
 * Retrieve at most `limit` chunks, spread across the selected chapter (or across
 * chapters when none is selected). Ordering is stable so prompts are predictable.
 */
export function retrieveSources(bookId: number, chapterId: number | null, limit = 8): SourceChunk[] {
  if (chapterId !== null) {
    const rows = db
      .prepare(
        `SELECT ck.id, ck.chapter_id, ck.page_start AS page, ck.text,
                ch.number AS chapter_number, ch.title AS chapter_title
         FROM chunks ck LEFT JOIN chapters ch ON ch.id = ck.chapter_id
         WHERE ck.book_id = ? AND ck.chapter_id = ?
         ORDER BY ck.page_start, ck.id LIMIT 60`,
      )
      .all(bookId, chapterId) as unknown as SourceChunk[]
    return evenSample(rows, limit)
  }

  // One or two excerpts per chapter gives broad, balanced coverage.
  const rows = db
    .prepare(
      `SELECT id, chapter_id AS chapterId, page, text, chapter_number AS chapterNumber,
              chapter_title AS chapterTitle
       FROM (
         SELECT ck.id, ck.chapter_id, ck.page_start AS page, ck.text,
                ch.number AS chapter_number, ch.title AS chapter_title,
                ROW_NUMBER() OVER (PARTITION BY ck.chapter_id ORDER BY ck.page_start, ck.id) AS rn
         FROM chunks ck LEFT JOIN chapters ch ON ch.id = ck.chapter_id
         WHERE ck.book_id = ?
       ) WHERE rn <= 2
       ORDER BY chapter_id LIMIT ?`,
    )
    .all(bookId, limit) as unknown as SourceChunk[]
  return rows
}

export function sourceLabel(s: SourceChunk): string {
  const chapter = s.chapterNumber !== null ? `Ch ${s.chapterNumber}` : s.chapterTitle ?? 'Book'
  return s.page !== null ? `${chapter}, p. ${s.page}` : chapter
}

// ---------------- AI prompt ----------------

const MAX_EXCERPT_CHARS = 1400

export function buildMessages(opts: {
  book: BookMeta
  chapterTitle: string | null
  types: GenType[]
  count: number
  difficulty: string
  marks: number | null
  instructions: string | null
  sources: SourceChunk[]
}): ChatMessage[] {
  const meta = [
    opts.book.board ? `Board: ${opts.book.board}` : null,
    opts.book.classLevel ? `Class: ${opts.book.classLevel}` : null,
    opts.book.subject ? `Subject: ${opts.book.subject}` : null,
    `Book: ${opts.book.title}`,
    opts.chapterTitle ? `Chapter: ${opts.chapterTitle}` : null,
  ]
    .filter(Boolean)
    .join('\n')

  const excerpts = opts.sources
    .map((s, i) => `--- Excerpt ${i + 1} [${sourceLabel(s)}] ---\n${s.text.slice(0, MAX_EXCERPT_CHARS)}`)
    .join('\n\n')

  const system = `You are an experienced examination question writer. Write clear, curriculum-appropriate questions using ONLY the textbook excerpts provided by the user. Never invent facts, page numbers, chapter names, or citations. If the excerpts do not support a question, do not write it.

Return ONLY valid JSON — no markdown fences, no commentary — as a JSON array. Each object must have exactly these keys:
- "type": one of ${opts.types.map((t) => `"${t}"`).join(', ')}
- "text": the question statement
- "options": array of 2-6 strings ONLY for mcq; otherwise null
- "answer": concise correct answer (string)
- "explanation": one short sentence (string)
- "difficulty": "easy" | "medium" | "hard"
- "marks": integer
- "sourceRef": copy one excerpt label EXACTLY (e.g. "${opts.sources.length > 0 ? sourceLabel(opts.sources[0]) : 'Ch 1, p. 2'}"), or null if the question is not directly supported by a single excerpt`

  const user = `Create ${opts.count} question(s) at ${opts.difficulty} difficulty${opts.marks ? `, about ${opts.marks} marks each` : ''}.
${meta}
${opts.instructions ? `Additional teacher instructions: ${opts.instructions}` : ''}

TEXTBOOK EXCERPTS:
${excerpts}`

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

// ---------------- Output validation ----------------

function asString(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null
}

export function sanitizeSourceRef(ref: unknown, sources: SourceChunk[]): string | null {
  const value = asString(ref, 300)
  if (!value) return null
  const pages = new Set(sources.map((s) => s.page).filter((p): p is number => p !== null))
  if (pages.size > 0) {
    for (const match of value.matchAll(/\b(\d{1,4})\b/g)) {
      if (pages.has(Number(match[1]))) return value
    }
    return null
  }
  // Page-less documents (DOCX/TXT): verify the ref names a real chapter.
  for (const s of sources) {
    if (s.chapterTitle && value.toLowerCase().includes(s.chapterTitle.toLowerCase())) return value
    if (s.chapterNumber !== null) {
      const re = new RegExp(`\\bch(?:apter)?\\s*${s.chapterNumber}\\b`, 'i')
      if (re.test(value)) return value
    }
  }
  return null
}

interface AIItem {
  type?: unknown
  text?: unknown
  options?: unknown
  answer?: unknown
  explanation?: unknown
  difficulty?: unknown
  marks?: unknown
  sourceRef?: unknown
}

export function parseAIQuestions(
  raw: string,
  allowed: GenType[],
  sources: SourceChunk[],
  fallback: { difficulty: 'easy' | 'medium' | 'hard'; marks: number },
): { questions: DraftQuestion[]; skipped: number } {
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('The AI response did not contain a JSON array of questions.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    throw new Error('The AI response was not valid JSON.')
  }
  if (!Array.isArray(parsed)) throw new Error('The AI response was not a JSON array.')

  const out: DraftQuestion[] = []
  let skipped = 0

  for (const item of parsed as AIItem[]) {
    const type = typeof item.type === 'string' && (allowed as string[]).includes(item.type)
      ? (item.type as GenType)
      : null
    const text = asString(item.text, 2000)
    if (!type || !text) {
      skipped++
      continue
    }
    let options: string[] | null = null
    if (type === 'mcq') {
      if (!Array.isArray(item.options)) {
        skipped++
        continue
      }
      const list = item.options
        .map((o) => asString(o, 300))
        .filter((o): o is string => o !== null)
      if (list.length < 2 || list.length > 6) {
        skipped++
        continue
      }
      options = list
    }
    const answer = asString(item.answer, 2000)
    const difficulty =
      item.difficulty === 'easy' || item.difficulty === 'medium' || item.difficulty === 'hard'
        ? item.difficulty
        : fallback.difficulty
    const marks =
      typeof item.marks === 'number' && Number.isInteger(item.marks) && item.marks >= 1 && item.marks <= 50
        ? item.marks
        : fallback.marks
    out.push({
      type,
      text,
      options,
      answer,
      explanation: asString(item.explanation, 3000),
      difficulty,
      marks,
      sourceRef: sanitizeSourceRef(item.sourceRef, sources),
    })
  }
  return { questions: out, skipped }
}

// ---------------- Rule-based generation ----------------

const STOPWORDS = new Set(
  'about above after again against also among another because been before being below between both could does doing down during each either every from further have having here into itself just more most much must only other ought ours ourselves over same should some such than that their theirs them then there these they this those through under until very were what when where which while whom why will with would your yours'.split(
    ' ',
  ),
)

interface Sentence {
  text: string
  source: SourceChunk
}

function splitSentences(sources: SourceChunk[]): Sentence[] {
  const out: Sentence[] = []
  const seen = new Set<string>()
  for (const source of sources) {
    for (const raw of source.text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)) {
      const sentence = raw.trim()
      const words = sentence.split(/\s+/)
      if (words.length < 8 || words.length > 45) continue
      if (sentence.length > 400) continue
      const key = sentence.toLowerCase().replace(/[^a-z0-9 ]/g, '')
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ text: sentence, source })
    }
  }
  return out
}

const keyTerm = (sentence: string): string | null => sentence
  .split(/[^A-Za-z'-]+/)
  .filter((w) => w.length >= 7 && !STOPWORDS.has(w.toLowerCase()))
  .sort((a, b) => b.length - a.length)[0] ?? null

export function ruleGenerate(
  sources: SourceChunk[],
  count: number,
  types: GenType[],
  fallbackDifficulty: 'easy' | 'medium' | 'hard',
): DraftQuestion[] {
  const sentences = splitSentences(sources)
  const wantsCloze = types.includes('fill_blank')
  const wantsShort = types.includes('short') || types.includes('definition')
  if (!wantsCloze && !wantsShort) return []

  const drafts: DraftQuestion[] = []
  for (const s of sentences) {
    if (drafts.length >= count) break
    const term = keyTerm(s.text)
    if (!term) continue
    const label = sourceLabel(s.source)
    if (wantsCloze && (drafts.length % 2 === 0 || !wantsShort)) {
      const replaced = s.text.replace(term, '__________')
      if (replaced === s.text) continue
      drafts.push({
        type: 'fill_blank',
        text: replaced,
        options: null,
        answer: term,
        explanation: 'Generated from the textbook sentence — the answer is the removed word. Review before use.',
        difficulty: fallbackDifficulty,
        marks: 1,
        sourceRef: label,
      })
    } else if (wantsShort) {
      drafts.push({
        type: 'short',
        text: `Briefly explain "${term}" as described in the textbook.`,
        options: null,
        answer: s.text,
        explanation: 'Answer grounded in the textbook excerpt. Review before use.',
        difficulty: fallbackDifficulty,
        marks: 2,
        sourceRef: label,
      })
    }
  }
  return drafts.slice(0, count)
}

// ---------------- Persistence ----------------

export function insertDrafts(
  userId: number,
  book: BookMeta,
  chapterId: number | null,
  topicId: number | null,
  drafts: DraftQuestion[],
  method: 'ai' | 'rule',
): number[] {
  const insert = db.prepare(
    `INSERT INTO questions
      (owner_id, type, text, options_json, answer, explanation, marks, difficulty,
       board, class_level, subject, chapter_id, topic_id, book_id, source_ref,
       origin, generation_method, verified, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft')`,
  )
  const ids: number[] = []
  for (const d of drafts) {
    const r = insert.run(
      userId, d.type, d.text, d.options ? JSON.stringify(d.options) : null,
      d.answer, d.explanation, d.marks, d.difficulty,
      book.board, book.classLevel, book.subject,
      chapterId, topicId, book.id, d.sourceRef,
      method, method,
    )
    ids.push(Number(r.lastInsertRowid))
  }
  return ids
}

// ---------------- Orchestration ----------------

export interface GenerationInput {
  book: BookMeta
  chapterId: number | null
  chapterTitle: string | null
  topicId: number | null
  types: GenType[]
  count: number
  difficulty: 'easy' | 'medium' | 'hard'
  marks: number | null
  instructions: string | null
  mode: 'auto' | 'ai' | 'rules'
}

export interface GenerationResult {
  mode: 'ai' | 'rules'
  provider: string | null
  model: string | null
  created: number
  skipped: number
  fallbackReason: string | null
  questionIds: number[]
}

export async function generate(
  userId: number,
  input: GenerationInput,
  active: ResolvedAIConfig | null,
): Promise<GenerationResult> {
  if (!active && input.mode === 'ai') {
    throw new Error('No AI provider is configured. Add one in AI Settings or use rule-based generation.')
  }

  const sources = retrieveSources(input.book.id, input.chapterId, 8)
  if (sources.length === 0) {
    throw new Error('This book has no extracted text to generate from. Import a book with a text layer first.')
  }

  const useAI = input.mode !== 'rules' && active !== null
  const fallback = { difficulty: input.difficulty, marks: input.marks ?? 2 }

  if (useAI && active) {
    try {
      const messages = buildMessages({
        book: input.book,
        chapterTitle: input.chapterTitle,
        types: input.types,
        count: input.count,
        difficulty: input.difficulty,
        marks: input.marks,
        instructions: input.instructions,
        sources,
      })
      const raw = await aiChat(active, messages, { maxTokens: Math.min(4000, 400 * input.count), temperature: 0.35 })
      const parsed = parseAIQuestions(raw, input.types, sources, fallback)
      if (parsed.questions.length > 0) {
        const drafts = parsed.questions.slice(0, input.count)
        const ids = insertDrafts(userId, input.book, input.chapterId, input.topicId, drafts, 'ai')
        return {
          mode: 'ai',
          provider: active.preset.id,
          model: active.model,
          created: ids.length,
          skipped: parsed.skipped + (parsed.questions.length - drafts.length),
          fallbackReason: null,
          questionIds: ids,
        }
      }
      // Valid JSON but nothing usable: fall back rather than pretend success.
      const drafts = ruleGenerate(sources, input.count, input.types, input.difficulty)
      const ids = insertDrafts(userId, input.book, input.chapterId, input.topicId, drafts, 'rule')
      return {
        mode: 'rules',
        provider: active.preset.id,
        model: active.model,
        created: ids.length,
        skipped: parsed.skipped,
        fallbackReason: 'The AI returned no valid questions, so rule-based generation was used instead.',
        questionIds: ids,
      }
    } catch (err) {
      if (input.mode === 'ai') throw err
      const reason = err instanceof Error ? err.message : String(err)
      const drafts = ruleGenerate(sources, input.count, input.types, input.difficulty)
      const ids = insertDrafts(userId, input.book, input.chapterId, input.topicId, drafts, 'rule')
      return {
        mode: 'rules',
        provider: active.preset.id,
        model: active.model,
        created: ids.length,
        skipped: 0,
        fallbackReason: `AI request failed (${reason}). Rule-based generation was used instead.`,
        questionIds: ids,
      }
    }
  }

  const drafts = ruleGenerate(sources, input.count, input.types, input.difficulty)
  const ids = insertDrafts(userId, input.book, input.chapterId, input.topicId, drafts, 'rule')
  return {
    mode: 'rules',
    provider: null,
    model: null,
    created: ids.length,
    skipped: 0,
    fallbackReason: null,
    questionIds: ids,
  }
}
