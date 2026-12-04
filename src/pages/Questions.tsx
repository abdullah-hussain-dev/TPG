import { useCallback, useEffect, useState } from 'react'
import { BookOpenCheck, Plus, Pencil, Check, X, Trash2, Search, ShieldCheck, Sparkles, Wand2, ChevronDown } from 'lucide-react'
import { api, type Book, type Chapter, type GenerationResult, type Question, type QuestionType } from '../lib/api.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, EmptyState, ErrorText, Field, GlassPanel, Input, Select } from '../components/ui.tsx'

const TYPES: { value: QuestionType; label: string }[] = [
  { value: 'mcq', label: 'MCQ' },
  { value: 'short', label: 'Short question' },
  { value: 'long', label: 'Long question' },
  { value: 'fill_blank', label: 'Fill in the blanks' },
  { value: 'true_false', label: 'True / False' },
  { value: 'definition', label: 'Definition' },
  { value: 'numerical', label: 'Numerical' },
  { value: 'structured', label: 'Structured' },
]
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES.map((t) => [t.value, t.label]))

const DIFF_LABEL: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' }

// ---------------- Editor ----------------

interface EditorState {
  id: number | null
  type: QuestionType
  text: string
  options: string[]
  answer: string
  explanation: string
  marks: number
  difficulty: 'easy' | 'medium' | 'hard'
  subject: string
  classLevel: string
  board: string
  sourceRef: string
  tags: string
  bookId: string
  chapterId: string
}

const EMPTY: EditorState = {
  id: null,
  type: 'short',
  text: '',
  options: ['', '', '', ''],
  answer: '',
  explanation: '',
  marks: 2,
  difficulty: 'medium',
  subject: '',
  classLevel: '',
  board: '',
  sourceRef: '',
  tags: '',
  bookId: '',
  chapterId: '',
}

function toEditor(q: Question): EditorState {
  return {
    id: q.id,
    type: q.type,
    text: q.text,
    options: q.options ?? EMPTY.options,
    answer: q.answer ?? '',
    explanation: q.explanation ?? '',
    marks: q.marks,
    difficulty: q.difficulty,
    subject: q.subject ?? '',
    classLevel: q.classLevel ?? '',
    board: q.board ?? '',
    sourceRef: q.sourceRef ?? '',
    tags: q.tags.join(', '),
    bookId: q.bookId ? String(q.bookId) : '',
    chapterId: q.chapterId ? String(q.chapterId) : '',
  }
}

function QuestionEditor({
  initial,
  onClose,
  onSaved,
}: {
  initial: EditorState
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<EditorState>(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof EditorState>(k: K, v: EditorState[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    setError(null)
    setBusy(true)
    try {
      const payload: Record<string, unknown> = {
        type: form.type,
        text: form.text,
        marks: form.marks,
        difficulty: form.difficulty,
        answer: form.answer || null,
        explanation: form.explanation || null,
        subject: form.subject || null,
        class_level: form.classLevel || null,
        board: form.board || null,
        source_ref: form.sourceRef || null,
        tags: form.tags,
        options: form.type === 'mcq' ? form.options.filter((o) => o.trim()) : [],
        book_id: form.bookId ? Number(form.bookId) : null,
        chapter_id: form.chapterId ? Number(form.chapterId) : null,
      }
      if (form.id) await api.patch(`/questions/${form.id}`, payload)
      else await api.post('/questions', payload)
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <GlassPanel strong className="max-h-[90vh] w-full max-w-2xl animate-fade-up overflow-y-auto p-7" >
        <div onClick={(e) => e.stopPropagation()}>
          <h2 className="mb-5 font-display text-lg font-semibold">
            {form.id ? 'Edit question' : 'Add question'}
          </h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Type">
              <Select value={form.type} onChange={(e) => set('type', e.target.value as QuestionType)}>
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Marks">
              <Input type="number" min={1} max={100} value={form.marks}
                onChange={(e) => set('marks', Math.max(1, Math.round(Number(e.target.value) || 1)))} />
            </Field>
            <Field label="Difficulty">
              <Select value={form.difficulty} onChange={(e) => set('difficulty', e.target.value as EditorState['difficulty'])}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </Select>
            </Field>
          </div>

          <div className="mt-4">
            <Field label="Question text">
              <textarea
                className="input min-h-20"
                value={form.text}
                onChange={(e) => set('text', e.target.value)}
                placeholder="Type the question…"
              />
            </Field>
          </div>

          {form.type === 'mcq' && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {form.options.map((opt, i) => (
                <Field key={i} label={`Option ${String.fromCharCode(65 + i)}`}>
                  <Input
                    value={opt}
                    onChange={(e) => {
                      const next = [...form.options]
                      next[i] = e.target.value
                      set('options', next)
                    }}
                  />
                </Field>
              ))}
            </div>
          )}

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Answer" hint={form.type === 'mcq' ? 'e.g. A' : form.type === 'true_false' ? 'True or False' : undefined}>
              <Input value={form.answer} onChange={(e) => set('answer', e.target.value)} />
            </Field>
            <Field label="Source reference" hint="e.g. Ch 3, p. 45 — shown as the citation.">
              <Input value={form.sourceRef} onChange={(e) => set('sourceRef', e.target.value)} />
            </Field>
          </div>

          <div className="mt-4">
            <Field label="Explanation (optional)">
              <textarea className="input min-h-16" value={form.explanation} onChange={(e) => set('explanation', e.target.value)} />
            </Field>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Field label="Subject">
              <Input value={form.subject} onChange={(e) => set('subject', e.target.value)} placeholder="e.g. Physics" />
            </Field>
            <Field label="Class">
              <Input value={form.classLevel} onChange={(e) => set('classLevel', e.target.value)} placeholder="e.g. Class 9" />
            </Field>
            <Field label="Tags" hint="Comma-separated">
              <Input value={form.tags} onChange={(e) => set('tags', e.target.value)} placeholder="motion, newton" />
            </Field>
          </div>

          <div className="mt-5">
            <ErrorText>{error}</ErrorText>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={() => void save()} loading={busy}>
              {form.id ? 'Save changes' : 'Add question'}
            </Button>
          </div>
        </div>
      </GlassPanel>
    </div>
  )
}

// ---------------- AI generation ----------------

const GEN_TYPE_OPTIONS: { value: QuestionType; label: string }[] = [
  { value: 'mcq', label: 'MCQ' },
  { value: 'short', label: 'Short' },
  { value: 'fill_blank', label: 'Fill blanks' },
  { value: 'true_false', label: 'True/False' },
  { value: 'long', label: 'Long' },
  { value: 'definition', label: 'Definition' },
]

function GenerationModal({ onClose, onGenerated }: { onClose: () => void; onGenerated: () => void }) {
  const [books, setBooks] = useState<Book[] | null>(null)
  const [bookId, setBookId] = useState('')
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [chapterId, setChapterId] = useState('')
  const [types, setTypes] = useState<QuestionType[]>(['mcq', 'short'])
  const [count, setCount] = useState(5)
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium')
  const [marks, setMarks] = useState('')
  const [mode, setMode] = useState<'auto' | 'ai' | 'rules'>('auto')
  const [instructions, setInstructions] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<GenerationResult | null>(null)

  useEffect(() => {
    api
      .get<{ books: Book[] }>('/books')
      .then((res) => {
        setBooks(res.books)
        if (res.books.length === 1) setBookId(String(res.books[0].id))
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load books'))
  }, [])

  useEffect(() => {
    setChapterId('')
    if (!bookId) {
      setChapters([])
      return
    }
    api
      .get<{ chapters: Chapter[] }>(`/books/${bookId}`)
      .then((res) => setChapters(res.chapters))
      .catch(() => setChapters([]))
  }, [bookId])

  function toggleType(t: QuestionType) {
    setTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
  }

  async function run() {
    setError(null)
    setResult(null)
    if (!bookId) {
      setError('Choose a textbook to ground the questions in.')
      return
    }
    if (types.length === 0) {
      setError('Select at least one question type.')
      return
    }
    setBusy(true)
    try {
      const res = await api.post<GenerationResult>('/ai/generate', {
        bookId: Number(bookId),
        chapterId: chapterId ? Number(chapterId) : null,
        types,
        count,
        difficulty,
        marks: marks.trim() ? Number(marks) : null,
        mode,
        instructions: instructions.trim() || null,
      })
      setResult(res)
      onGenerated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed')
    } finally {
      setBusy(false)
    }
  }

  const rulesOnlyTypes = types.every((t) => !['fill_blank', 'short', 'definition'].includes(t))

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <GlassPanel strong className="max-h-[90vh] w-full max-w-2xl animate-fade-up overflow-y-auto p-7">
        <div onClick={(e) => e.stopPropagation()}>
          <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold">
            <Wand2 size={18} className="text-[--color-accent-2]" /> Generate questions
          </h2>
          <p className="mb-5 text-sm text-[--color-text-dim]">
            Questions are generated from the textbook's extracted text and saved as drafts for your review.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Textbook">
              <select className="input" value={bookId} onChange={(e) => setBookId(e.target.value)}>
                <option value="">Choose a book…</option>
                {books?.map((b) => (
                  <option key={b.id} value={b.id}>{b.title}</option>
                ))}
              </select>
            </Field>
            <Field label="Chapter (optional)">
              <select className="input" value={chapterId} onChange={(e) => setChapterId(e.target.value)} disabled={!bookId}>
                <option value="">Whole book</option>
                {chapters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.number !== null ? `Ch ${ch.number} — ` : ''}{ch.title}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="mt-4">
            <p className="mb-1.5 text-[0.8rem] font-medium text-[--color-text-dim]">Question types</p>
            <div className="flex flex-wrap gap-2">
              {GEN_TYPE_OPTIONS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => toggleType(t.value)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    types.includes(t.value)
                      ? 'border-[--color-accent]/50 bg-[--color-accent]/15 text-[--color-accent]'
                      : 'border-[--color-border] text-[--color-text-dim] hover:border-[--color-border-bright]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-4">
            <Field label="Count">
              <Input type="number" min={1} max={20} value={count}
                onChange={(e) => setCount(Math.min(20, Math.max(1, Math.round(Number(e.target.value) || 1))))} />
            </Field>
            <Field label="Difficulty">
              <Select value={difficulty} onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </Select>
            </Field>
            <Field label="Marks each" hint="Blank = auto">
              <Input type="number" min={1} max={50} value={marks} onChange={(e) => setMarks(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Engine">
              <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="auto">Auto</option>
                <option value="ai">AI only</option>
                <option value="rules">Rules only</option>
              </Select>
            </Field>
          </div>

          <div className="mt-4">
            <Field label="Instructions (optional)" hint="e.g. “Focus on numerical problems” or “Use simple language”.">
              <textarea className="input min-h-16" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
            </Field>
          </div>

          <div className="mt-3 rounded-lg border border-[--color-border] bg-white/[0.02] px-3 py-2 text-xs text-[--color-text-dim]">
            <ChevronDown size={12} className="mr-1 inline" />
            <strong className="text-[--color-text]">Auto</strong> uses your configured AI provider and falls back to
            the offline rule engine if it is unavailable. Rule mode supports fill-in-the-blank, short and definition
            questions. {rulesOnlyTypes && 'Select one of those types to use rules mode.'}
          </div>

          <ErrorText>{error}</ErrorText>

          {result && (
            <div className="mt-4 rounded-xl border border-[--color-success]/25 bg-[--color-success]/10 px-4 py-3 text-sm">
              <p className="font-semibold text-[--color-success]">
                {result.created} question{result.created === 1 ? '' : 's'} created as drafts
                {result.created === 0 && ' — nothing usable was produced'}
              </p>
              <p className="mt-1 text-xs text-[--color-text-dim]">
                Engine: {result.mode === 'ai' ? `AI (${result.provider} · ${result.model})` : 'offline rules'}
                {result.skipped > 0 && ` · ${result.skipped} invalid AI item(s) discarded`}
              </p>
              {result.fallbackReason && (
                <p className="mt-1 text-xs text-[--color-warning]">{result.fallbackReason}</p>
              )}
              {result.created === 0 && result.mode === 'rules' && (
                <p className="mt-1 text-xs text-[--color-text-dim]">
                  The offline engine only creates fill-in-the-blank / short / definition questions from textbook sentences.
                </p>
              )}
            </div>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Close</Button>
            <Button onClick={() => void run()} loading={busy}>
              <Wand2 size={15} /> Generate
            </Button>
          </div>
        </div>
      </GlassPanel>
    </div>
  )
}

// ---------------- Page ----------------

export function Questions() {
  const [items, setItems] = useState<Question[] | null>(null)
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [type, setType] = useState('')
  const [difficulty, setDifficulty] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [showGenerate, setShowGenerate] = useState(false)

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (search.trim()) params.set('search', search.trim())
      if (type) params.set('type', type)
      if (difficulty) params.set('difficulty', difficulty)
      if (status) params.set('status', status)
      const res = await api.get<{ total: number; items: Question[] }>(`/questions?${params}`)
      setItems(res.items)
      setTotal(res.total)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load questions')
    }
  }, [search, type, difficulty, status])

  useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load])

  async function setStatusOf(q: Question, s: 'approved' | 'rejected' | 'draft') {
    await api.patch(`/questions/${q.id}`, { status: s })
    void load()
  }

  async function del(q: Question) {
    if (!window.confirm('Delete this question permanently?')) return
    await api.del(`/questions/${q.id}`)
    void load()
  }

  return (
    <>
      <PageHeader
        title="Question Bank"
        subtitle={items ? `${total} question${total === 1 ? '' : 's'}` : 'Loading…'}
        actions={
          <>
            <Button variant="outline" onClick={() => setShowGenerate(true)}>
              <Wand2 size={15} /> Generate with AI
            </Button>
            <Button onClick={() => setEditor({ ...EMPTY })}><Plus size={15} /> Add question</Button>
          </>
        }
      />

      {/* Filters */}
      <GlassPanel className="mb-6 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[--color-text-faint]" />
          <Input
            className="pl-9"
            placeholder="Search text or answer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </Select>
        <Select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
          <option value="">All difficulties</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </Select>
      </GlassPanel>

      <ErrorText>{error}</ErrorText>

      {items && items.length === 0 && (
        <EmptyState
          icon={<BookOpenCheck size={28} />}
          title={search || type || difficulty || status ? 'No questions match these filters' : 'The bank is empty'}
          description={
            search || type || difficulty || status
              ? 'Try clearing a filter or two.'
              : 'Add questions manually, or import textbooks and generate them with AI in the next stage.'
          }
          action={<Button onClick={() => setEditor({ ...EMPTY })}><Plus size={15} /> Add question</Button>}
        />
      )}

      <div className="flex flex-col gap-3">
        {items?.map((q) => (
          <GlassPanel key={q.id} className="animate-fade-up p-5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="accent">{TYPE_LABEL[q.type] ?? q.type}</Badge>
              <Badge>{DIFF_LABEL[q.difficulty]}</Badge>
              <Badge>{q.marks} marks</Badge>
              {q.status === 'approved' && <Badge tone="success">approved</Badge>}
              {q.status === 'rejected' && <Badge tone="danger">rejected</Badge>}
              {q.status === 'draft' && <Badge>draft</Badge>}
              {q.generationMethod === 'ai' && (
                <Badge tone="warning">
                  <Sparkles size={10} /> AI{q.verified ? ' · source-verified' : ' · unverified'}
                </Badge>
              )}
              {q.generationMethod === 'rule' && (
                <Badge tone="warning">
                  <Sparkles size={10} /> rule-based · unverified
                </Badge>
              )}
              {q.sourceRef && (
                <span className="inline-flex items-center gap-1 text-[--color-text-faint]">
                  <ShieldCheck size={11} /> {q.sourceRef}
                </span>
              )}
            </div>
            <p className="mt-3 text-[0.95rem] leading-relaxed">{q.text}</p>
            {q.options && q.options.length > 0 && (
              <ul className="mt-2 grid gap-1 text-sm text-[--color-text-dim] sm:grid-cols-2">
                {q.options.map((o, i) => (
                  <li key={i}>
                    <span className="font-semibold text-[--color-text-faint]">{String.fromCharCode(65 + i)}.</span> {o}
                  </li>
                ))}
              </ul>
            )}
            {q.answer && (
              <p className="mt-2 text-sm text-[--color-success]">
                <span className="font-semibold">Answer:</span> {q.answer}
              </p>
            )}
            {q.explanation && (
              <p className="mt-1 text-sm italic text-[--color-text-faint]">{q.explanation}</p>
            )}
            {q.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {q.tags.map((t) => (
                  <span key={t} className="rounded-full border border-[--color-border] px-2 py-0.5 text-[0.7rem] text-[--color-text-dim]">
                    {t}
                  </span>
                ))}
              </div>
            )}
            <div className="mt-4 flex items-center gap-1.5">
              {q.status !== 'approved' && (
                <Button variant="ghost" onClick={() => void setStatusOf(q, 'approved')}>
                  <Check size={14} /> Approve
                </Button>
              )}
              {q.status !== 'rejected' && (
                <Button variant="ghost" onClick={() => void setStatusOf(q, 'rejected')}>
                  <X size={14} /> Reject
                </Button>
              )}
              <Button variant="ghost" onClick={() => setEditor(toEditor(q))}>
                <Pencil size={13} /> Edit
              </Button>
              <Button variant="ghost" className="ml-auto" onClick={() => void del(q)}>
                <Trash2 size={13} /> Delete
              </Button>
            </div>
          </GlassPanel>
        ))}
      </div>

      {editor && (
        <QuestionEditor initial={editor} onClose={() => setEditor(null)} onSaved={() => void load()} />
      )}

      {showGenerate && (
        <GenerationModal onClose={() => setShowGenerate(false)} onGenerated={() => void load()} />
      )}
    </>
  )
}
