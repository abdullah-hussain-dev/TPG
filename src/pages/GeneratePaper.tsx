import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FilePlus2, Plus, Trash2, ChevronUp, ChevronDown, BookOpenCheck,
  ShieldCheck, AlertTriangle, Wand2,
} from 'lucide-react'
import { api, type Book, type PaperDetail, type QuestionType } from '../lib/api.ts'
import { useAuth } from '../stores/auth.ts'
import { navigate } from '../lib/router.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import {
  Button, ErrorText, Field, GlassPanel, Input, Select, Spinner,
} from '../components/ui.tsx'
import { QUESTION_TYPE_OPTIONS } from '../lib/questionTypes.ts'

const DIFFICULTY_OPTIONS = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
]

interface DraftSection {
  key: string
  title: string
  instructions: string
  types: QuestionType[]
  count: number
  marks: string
  difficulty: 'easy' | 'medium' | 'hard' | 'mixed'
}

let sectionSeq = 0
function newSection(overrides: Partial<DraftSection> = {}): DraftSection {
  sectionSeq += 1
  return {
    key: `s${sectionSeq}`,
    title: '',
    instructions: '',
    types: ['mcq'],
    count: 5,
    marks: '1',
    difficulty: 'mixed',
    ...overrides,
  }
}

const DEFAULT_SECTIONS: DraftSection[] = [
  newSection({ title: 'Section A — Multiple choice', types: ['mcq'], count: 5, marks: '1' }),
  newSection({ title: 'Section B — Short answer', types: ['short'], count: 3, marks: '' }),
]

export function GeneratePaper() {
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState('')
  const [classLevel, setClassLevel] = useState('')
  const [board, setBoard] = useState('')
  const [duration, setDuration] = useState('90')
  const [instructions, setInstructions] = useState('')
  const [bookId, setBookId] = useState('')
  const [books, setBooks] = useState<Book[] | null>(null)
  const [supply, setSupply] = useState<number | null>(null)
  const [sections, setSections] = useState<DraftSection[]>(DEFAULT_SECTIONS)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const loadBooks = useCallback(() => {
    api
      .get<{ books: Book[] }>('/books')
      .then((res) => setBooks(res.books.filter((b) => b.status === 'ready')))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load textbooks'))
  }, [])

  useEffect(() => {
    if (user?.role === 'teacher') loadBooks()
  }, [user?.role, loadBooks])

  useEffect(() => {
    if (user?.role !== 'teacher') return
    let cancelled = false
    const query = new URLSearchParams({ status: 'approved', limit: '1' })
    if (bookId) query.set('bookId', bookId)
    api
      .get<{ total: number }>(`/questions?${query.toString()}`)
      .then((res) => {
        if (!cancelled) setSupply(res.total)
      })
      .catch(() => {
        if (!cancelled) setSupply(null)
      })
    return () => {
      cancelled = true
    }
  }, [bookId, user?.role])

  const requested = useMemo(() => sections.reduce((n, s) => n + s.count, 0), [sections])

  if (user?.role !== 'teacher') {
    return (
      <>
        <PageHeader title="Generate Paper" subtitle="Teacher account required" />
        <GlassPanel className="p-8 text-sm text-[--color-text-dim]">
          Students can view papers shared with them from <strong className="text-[--color-text]">My Papers</strong>.
        </GlassPanel>
      </>
    )
  }

  function updateSection(key: string, patch: Partial<DraftSection>) {
    setSections((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  }

  function toggleType(key: string, type: QuestionType) {
    setSections((prev) =>
      prev.map((s) => {
        if (s.key !== key) return s
        const types = s.types.includes(type) ? s.types.filter((t) => t !== type) : [...s.types, type]
        return { ...s, types }
      }),
    )
  }

  function moveSection(index: number, delta: number) {
    setSections((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  async function createPaper() {
    setError(null)
    if (title.trim().length < 3) {
      setError('Give the paper a title of at least 3 characters.')
      return
    }
    for (const [i, s] of sections.entries()) {
      if (!s.title.trim()) {
        setError(`Section ${i + 1} needs a title.`)
        return
      }
      if (s.types.length === 0) {
        setError(`Section ${i + 1} needs at least one question type.`)
        return
      }
      if (!Number.isInteger(s.count) || s.count < 1 || s.count > 50) {
        setError(`Section ${i + 1}: question count must be 1–50.`)
        return
      }
      if (s.marks.trim() && (!Number.isInteger(Number(s.marks)) || Number(s.marks) < 1 || Number(s.marks) > 100)) {
        setError(`Section ${i + 1}: marks must be a whole number between 1 and 100, or blank to use each question's marks.`)
        return
      }
    }

    setBusy(true)
    try {
      const res = await api.post<{ paper: PaperDetail; warnings: string[] }>('/papers', {
        title: title.trim(),
        subject: subject.trim() || null,
        classLevel: classLevel.trim() || null,
        board: board.trim() || null,
        durationMinutes: duration.trim() ? Number(duration) : null,
        instructions: instructions.trim() || null,
        bookId: bookId ? Number(bookId) : null,
        sections: sections.map((s) => ({
          title: s.title.trim(),
          instructions: s.instructions.trim() || null,
          types: s.types,
          count: s.count,
          marks: s.marks.trim() ? Number(s.marks) : null,
          difficulty: s.difficulty,
        })),
      })
      navigate(`/papers/${res.paper.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the paper')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Generate Paper"
        subtitle="Build a blueprint; TPG selects only approved questions"
        actions={
          <Button variant="outline" onClick={() => navigate('/papers')}>
            <BookOpenCheck size={15} /> My Papers
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <GlassPanel className="animate-fade-up p-6">
            <h2 className="mb-4 font-display text-lg font-semibold">Paper details</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Field label="Title">
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Class 9 Physics — Midterm Examination"
                    maxLength={200}
                  />
                </Field>
              </div>
              <Field label="Subject">
                <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Physics" maxLength={100} />
              </Field>
              <Field label="Class">
                <Input value={classLevel} onChange={(e) => setClassLevel(e.target.value)} placeholder="Class 9" maxLength={50} />
              </Field>
              <Field label="Board">
                <Input value={board} onChange={(e) => setBoard(e.target.value)} placeholder="CBSE" maxLength={100} />
              </Field>
              <Field label="Duration (minutes)">
                <Input
                  type="number"
                  min={10}
                  max={600}
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  placeholder="90"
                />
              </Field>
              <div className="sm:col-span-2">
                <Field
                  label="Scope (optional)"
                  hint="Limit selection to one imported textbook. Leave empty to use your whole approved bank."
                >
                  <Select value={bookId} onChange={(e) => setBookId(e.target.value)}>
                    <option value="">All textbooks</option>
                    {books?.map((b) => (
                      <option key={b.id} value={b.id}>{b.title}</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="sm:col-span-2">
                <Field label="General instructions (optional)">
                  <textarea
                    className="input min-h-20"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    placeholder="e.g. Attempt all questions. Write answers in the answer booklet."
                    maxLength={3000}
                  />
                </Field>
              </div>
            </div>
          </GlassPanel>

          <div>
            <div className="mb-3 flex items-end justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold">Sections</h2>
                <p className="text-xs text-[--color-text-dim]">Each section fills from approved questions of the chosen types.</p>
              </div>
              <Button
                variant="outline"
                onClick={() => setSections((prev) => [...prev, newSection({ title: `Section ${String.fromCharCode(65 + prev.length)}` })])}
              >
                <Plus size={15} /> Add section
              </Button>
            </div>

            <div className="flex flex-col gap-4">
              {sections.map((s, index) => (
                <GlassPanel key={s.key} className="animate-fade-up p-5">
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-sm font-semibold">
                      <span className="grid size-6 place-items-center rounded-md bg-[--color-accent]/15 text-xs text-[--color-accent]">
                        {String.fromCharCode(65 + index)}
                      </span>
                      Section {index + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Move section up"
                        onClick={() => moveSection(index, -1)}
                        disabled={index === 0}
                        className="rounded-lg p-1.5 text-[--color-text-faint] transition hover:bg-white/5 hover:text-[--color-text] disabled:opacity-30"
                      >
                        <ChevronUp size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label="Move section down"
                        onClick={() => moveSection(index, 1)}
                        disabled={index === sections.length - 1}
                        className="rounded-lg p-1.5 text-[--color-text-faint] transition hover:bg-white/5 hover:text-[--color-text] disabled:opacity-30"
                      >
                        <ChevronDown size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label="Remove section"
                        onClick={() => setSections((prev) => prev.filter((x) => x.key !== s.key))}
                        disabled={sections.length === 1}
                        className="ml-1 rounded-lg p-1.5 text-[--color-text-faint] transition hover:bg-[--color-danger]/10 hover:text-[--color-danger] disabled:opacity-30"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-12">
                    <div className="sm:col-span-8">
                      <Field label="Title">
                        <Input
                          value={s.title}
                          onChange={(e) => updateSection(s.key, { title: e.target.value })}
                          placeholder="Section A — Multiple choice"
                          maxLength={120}
                        />
                      </Field>
                    </div>
                    <div className="sm:col-span-2">
                      <Field label="Questions">
                        <Input
                          type="number"
                          min={1}
                          max={50}
                          value={s.count}
                          onChange={(e) =>
                            updateSection(s.key, {
                              count: Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 1))),
                            })
                          }
                        />
                      </Field>
                    </div>
                    <div className="sm:col-span-2">
                      <Field label="Marks each" hint="Blank = original">
                        <Input
                          type="number"
                          min={1}
                          max={100}
                          value={s.marks}
                          onChange={(e) => updateSection(s.key, { marks: e.target.value })}
                          placeholder="auto"
                        />
                      </Field>
                    </div>
                    <div className="sm:col-span-12">
                      <p className="mb-1.5 text-[0.8rem] font-medium text-[--color-text-dim]">Question types</p>
                      <div className="flex flex-wrap gap-2">
                        {QUESTION_TYPE_OPTIONS.map((t) => (
                          <button
                            key={t.value}
                            type="button"
                            onClick={() => toggleType(s.key, t.value)}
                            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                              s.types.includes(t.value)
                                ? 'border-[--color-accent]/50 bg-[--color-accent]/15 text-[--color-accent]'
                                : 'border-[--color-border] text-[--color-text-dim] hover:border-[--color-border-bright]'
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="sm:col-span-4">
                      <Field label="Difficulty">
                        <Select
                          value={s.difficulty}
                          onChange={(e) => updateSection(s.key, { difficulty: e.target.value as DraftSection['difficulty'] })}
                        >
                          {DIFFICULTY_OPTIONS.map((d) => (
                            <option key={d.value} value={d.value}>{d.label}</option>
                          ))}
                        </Select>
                      </Field>
                    </div>
                    <div className="sm:col-span-8">
                      <Field label="Section instructions (optional)">
                        <Input
                          value={s.instructions}
                          onChange={(e) => updateSection(s.key, { instructions: e.target.value })}
                          placeholder="Attempt all questions."
                          maxLength={500}
                        />
                      </Field>
                    </div>
                  </div>
                </GlassPanel>
              ))}
            </div>
          </div>
        </div>

        {/* Summary */}
        <div className="lg:sticky lg:top-8 lg:self-start">
          <GlassPanel strong className="animate-fade-up p-6">
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
              <Wand2 size={18} className="text-[--color-accent-2]" /> Blueprint summary
            </h2>

            <dl className="mt-4 flex flex-col gap-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-[--color-text-dim]">Sections</dt>
                <dd className="font-semibold">{sections.length}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[--color-text-dim]">Questions requested</dt>
                <dd className="font-semibold">{requested}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[--color-text-dim]">Approved supply</dt>
                <dd className="font-semibold">
                  {supply === null ? <Spinner className="size-4" /> : supply}
                  {supply !== null && <span className="ml-1 text-xs font-normal text-[--color-text-faint]">{bookId ? 'in this book' : 'in bank'}</span>}
                </dd>
              </div>
            </dl>

            {supply !== null && supply === 0 && (
              <p className="mt-4 rounded-lg border border-[--color-warning]/25 bg-[--color-warning]/10 px-3 py-2 text-xs text-[--color-warning]">
                No approved questions {bookId ? 'in this textbook' : 'yet'}. Approve questions in the Question Bank first;
                auto-selection only uses approved items.
              </p>
            )}
            {supply !== null && supply > 0 && requested > supply && (
              <p className="mt-4 rounded-lg border border-[--color-warning]/25 bg-[--color-warning]/10 px-3 py-2 text-xs text-[--color-warning]">
                Requesting {requested} questions from {supply} approved. Sections may come up short — TPG will report
                exactly what it selected rather than fabricate entries.
              </p>
            )}

            <div className="mt-5 flex items-start gap-2 rounded-lg border border-[--color-border] bg-white/[0.02] p-3 text-xs text-[--color-text-dim]">
              <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[--color-success]" />
              <span>
                Only approved questions are auto-selected. You can add specific approved questions and adjust marks
                after the draft is created.
              </span>
            </div>

            <ErrorText>{error}</ErrorText>

            <Button className="mt-5 w-full" onClick={() => void createPaper()} loading={busy}>
              <FilePlus2 size={16} /> Create paper
            </Button>

            <p className="mt-3 flex items-start gap-1.5 text-xs text-[--color-text-faint]">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              Drafts are editable. Finalizing locks editing until you reopen.
            </p>
          </GlassPanel>
        </div>
      </div>
    </>
  )
}
