import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft, Plus, Trash2, Lock, LockOpen, Eye, EyeOff, Trophy, Clock,
  ListChecks, AlertTriangle, FileText, Search, Check, X, Share2, Printer, Download,
} from 'lucide-react'
import { api, type PaperDetail, type PaperItem, type Question } from '../lib/api.ts'
import { useAuth } from '../stores/auth.ts'
import { navigate, useRoute } from '../lib/router.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { SharePaperModal } from '../components/SharePaperModal.tsx'
import {
  Badge, Button, ErrorText, Field, GlassPanel, Input, Select, Spinner,
} from '../components/ui.tsx'
import { DIFFICULTY_LABEL, QUESTION_TYPE_LABEL } from '../lib/questionTypes.ts'

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

function AddQuestionModal({
  paper,
  onClose,
  onAdded,
}: {
  paper: PaperDetail
  onClose: () => void
  onAdded: (paper: PaperDetail) => void
}) {
  const [questions, setQuestions] = useState<Question[] | null>(null)
  const [search, setSearch] = useState('')
  const [sectionId, setSectionId] = useState(paper.sections[0] ? String(paper.sections[0].id) : '')
  const [extraUsed, setExtraUsed] = useState<Set<number>>(new Set())
  const [adding, setAdding] = useState<number | null>(null)
  const [addedCount, setAddedCount] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ items: Question[]; total: number }>('/questions?status=approved&limit=200')
      .then((res) => setQuestions(res.items))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load questions'))
  }, [])

  const used = useMemo(() => {
    const set = new Set<number>(extraUsed)
    for (const section of paper.sections) {
      for (const item of section.questions) {
        if (item.question) set.add(item.question.id)
      }
    }
    return set
  }, [paper, extraUsed])

  const filtered = useMemo(() => {
    if (!questions) return null
    const needle = search.trim().toLowerCase()
    return questions.filter(
      (q) => !used.has(q.id) && (!needle || q.text.toLowerCase().includes(needle) || (q.subject ?? '').toLowerCase().includes(needle)),
    )
  }, [questions, search, used])

  async function add(questionId: number) {
    setError(null)
    setAdding(questionId)
    try {
      const res = await api.post<{ paper: PaperDetail }>(`/papers/${paper.id}/questions`, {
        sectionId: Number(sectionId),
        questionId,
      })
      setExtraUsed((prev) => new Set(prev).add(questionId))
      setAddedCount((n) => n + 1)
      onAdded(res.paper)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the question')
    } finally {
      setAdding(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <GlassPanel strong className="flex max-h-[90vh] w-full max-w-3xl animate-fade-up flex-col p-6" >
        <div className="flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
                <Plus size={18} className="text-[--color-accent]" /> Add approved question
              </h2>
              <p className="mt-0.5 text-sm text-[--color-text-dim]">
                Only approved questions can be added. Approve drafts in the Question Bank first.
              </p>
            </div>
            <button onClick={onClose} className="rounded-lg p-1.5 text-[--color-text-faint] hover:bg-white/5 hover:text-[--color-text]" aria-label="Close">
              <X size={18} />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Add to section">
              <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                {paper.sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.title}</option>
                ))}
              </Select>
            </Field>
            <Field label="Search">
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[--color-text-faint]" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Question text or subject…" className="pl-9" />
              </div>
            </Field>
          </div>

          {addedCount > 0 && (
            <p className="mt-3 flex items-center gap-1.5 rounded-lg border border-[--color-success]/25 bg-[--color-success]/10 px-3 py-2 text-xs text-[--color-success]">
              <Check size={13} /> {addedCount} question{addedCount === 1 ? '' : 's'} added to the draft.
            </p>
          )}
          <ErrorText>{error}</ErrorText>

          <div className="mt-4 flex-1 overflow-y-auto rounded-xl border border-[--color-border]">
            {!filtered && !error && <div className="flex justify-center py-10"><Spinner /></div>}
            {filtered && filtered.length === 0 && (
              <p className="px-4 py-10 text-center text-sm text-[--color-text-dim]">
                {questions && questions.length === 0
                  ? 'No approved questions yet. Approve questions in the Question Bank, then return here.'
                  : 'No matching approved questions left to add.'}
              </p>
            )}
            {filtered?.map((q) => (
              <div key={q.id} className="flex items-start gap-3 border-b border-[--color-border] px-4 py-3 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm">{q.text}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-[0.7rem] text-[--color-text-faint]">
                    <Badge>{QUESTION_TYPE_LABEL[q.type] ?? q.type}</Badge>
                    <span>{DIFFICULTY_LABEL[q.difficulty]}</span>
                    <span>· {q.marks} mark{q.marks === 1 ? '' : 's'}</span>
                    {q.sourceRef && <span className="truncate">· {q.sourceRef}</span>}
                  </p>
                </div>
                <Button
                  variant="outline"
                  className="shrink-0 px-3 py-1.5"
                  loading={adding === q.id}
                  disabled={!sectionId}
                  onClick={() => void add(q.id)}
                >
                  Add
                </Button>
              </div>
            ))}
          </div>

          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={onClose}>Done</Button>
          </div>
        </div>
      </GlassPanel>
    </div>
  )
}

export function PaperView() {
  const route = useRoute()
  const paperId = Number(route.split('/')[2])
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  const [paper, setPaper] = useState<PaperDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showAnswers, setShowAnswers] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [exporting, setExporting] = useState<'pdf' | 'docx' | null>(null)

  const load = useCallback(() => {
    setError(null)
    api
      .get<{ paper: PaperDetail }>(`/papers/${paperId}`)
      .then((res) => setPaper(res.paper))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the paper'))
  }, [paperId])

  useEffect(() => {
    if (Number.isInteger(paperId) && paperId > 0) load()
    else setError('Paper not found')
  }, [paperId, load])

  const teacher = user?.role === 'teacher'
  const editable = teacher && paper?.status !== 'final'

  async function exportPaper(format: 'pdf' | 'docx') {
    if (!paper) return
    setError(null)
    setExporting(format)
    try {
      const query = teacher && showAnswers ? '?answers=1' : ''
      await api.download(
        `/papers/${paper.id}/export.${format}${query}`,
        `${paper.title}.${format}`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setExporting(null)
    }
  }

  async function setStatus(status: 'draft' | 'final') {
    if (!paper) return
    if (status === 'final' && !window.confirm('Finalize this paper? It becomes read-only until you reopen it.')) return
    setError(null)
    setBusy(true)
    try {
      const res = await api.patch<{ paper: PaperDetail }>(`/papers/${paper.id}`, { status })
      setPaper(res.paper)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the paper')
    } finally {
      setBusy(false)
    }
  }

  async function removePaper() {
    if (!paper) return
    if (!window.confirm('Delete this paper? The questions stay in your question bank.')) return
    setError(null)
    setBusy(true)
    try {
      await api.del(`/papers/${paper.id}`)
      navigate('/papers')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed')
      setBusy(false)
    }
  }

  async function removeItem(item: PaperItem) {
    if (!paper) return
    if (!window.confirm('Remove this question from the paper?')) return
    setError(null)
    try {
      const res = await api.del<{ paper: PaperDetail }>(`/papers/${paper.id}/questions/${item.id}`)
      setPaper(res.paper)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the question')
    }
  }

  async function saveMarks(item: PaperItem, next: number | null) {
    if (!paper) return
    setError(null)
    try {
      const res = await api.patch<{ paper: PaperDetail }>(`/papers/${paper.id}/questions/${item.id}`, {
        marksOverride: next,
      })
      setPaper(res.paper)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update marks')
    }
  }

  if (!paper) {
    return (
      <>
        <PageHeader
          title="Paper"
          subtitle={error ?? 'Loading…'}
          actions={
            <Button variant="ghost" onClick={() => navigate('/papers')}>
              <ArrowLeft size={15} /> My Papers
            </Button>
          }
        />
        <ErrorText>{error}</ErrorText>
        {!error && <div className="flex justify-center py-16"><Spinner className="size-7" /></div>}
      </>
    )
  }

  const meta = paper.config
  let questionNumber = 0

  return (
    <>
      <PageHeader
        className="print:hidden"
        title={paper.title}
        subtitle={[meta.subject, meta.classLevel, meta.board].filter(Boolean).join(' · ') || 'Examination paper'}
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate('/papers')}>
              <ArrowLeft size={15} /> All papers
            </Button>
            {teacher && (
              <>
                <Button variant="outline" onClick={() => setShareOpen(true)}>
                  <Share2 size={15} /> Share
                  {typeof paper.sharedCount === 'number' && paper.sharedCount > 0
                    ? ` (${paper.sharedCount})`
                    : ''}
                </Button>
                {editable && (
                  <Button variant="outline" onClick={() => setAddOpen(true)}>
                    <Plus size={15} /> Add questions
                  </Button>
                )}
                {paper.status === 'final' ? (
                  <Button variant="outline" loading={busy} onClick={() => void setStatus('draft')}>
                    <LockOpen size={15} /> Reopen
                  </Button>
                ) : (
                  <Button loading={busy} onClick={() => void setStatus('final')}>
                    <Lock size={15} /> Finalize
                  </Button>
                )}
              </>
            )}
          </>
        }
      />

      <ErrorText>{error}</ErrorText>

      <div className="mb-6 flex flex-wrap items-center gap-2 print:hidden">
        <Badge tone={paper.status === 'final' ? 'success' : 'warning'}>{paper.status}</Badge>
        <Badge tone="accent"><Trophy size={11} /> {paper.totalMarks} marks</Badge>
        <Badge><ListChecks size={11} /> {paper.questionCount} questions</Badge>
        {meta.durationMinutes && <Badge><Clock size={11} /> {meta.durationMinutes} minutes</Badge>}
        {teacher && typeof paper.sharedCount === 'number' && paper.sharedCount > 0 && (
          <Badge tone="success"><Share2 size={11} /> Shared with {paper.sharedCount}</Badge>
        )}
        {paper.unapproved > 0 && <Badge tone="danger"><AlertTriangle size={11} /> {paper.unapproved} unapproved</Badge>}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {teacher && (
            <button
              onClick={() => setShowAnswers((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[--color-border] px-3 py-1 text-xs font-medium text-[--color-text-dim] transition hover:border-[--color-border-bright] hover:text-[--color-text]"
            >
              {showAnswers ? <EyeOff size={12} /> : <Eye size={12} />}
              {showAnswers ? 'Hide answer key' : 'Show answer key'}
            </button>
          )}
          <div className="flex items-center gap-1 rounded-lg border border-[--color-border] p-1">
            <button
              onClick={() => void exportPaper('pdf')}
              disabled={exporting !== null}
              title={teacher && showAnswers ? 'Download PDF with answer key' : 'Download PDF'}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[--color-text-dim] transition hover:bg-white/5 hover:text-[--color-text] disabled:opacity-40"
            >
              {exporting === 'pdf' ? <Spinner className="size-3" /> : <Download size={12} />} PDF
            </button>
            <button
              onClick={() => void exportPaper('docx')}
              disabled={exporting !== null}
              title={teacher && showAnswers ? 'Download DOCX with answer key' : 'Download DOCX'}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[--color-text-dim] transition hover:bg-white/5 hover:text-[--color-text] disabled:opacity-40"
            >
              {exporting === 'docx' ? <Spinner className="size-3" /> : <Download size={12} />} DOCX
            </button>
            <button
              onClick={() => window.print()}
              title="Print this paper"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[--color-text-dim] transition hover:bg-white/5 hover:text-[--color-text]"
            >
              <Printer size={12} /> Print
            </button>
          </div>
        </div>
      </div>

      {meta.warnings.length > 0 && (
        <div className="mb-6 rounded-xl border border-[--color-warning]/25 bg-[--color-warning]/10 px-4 py-3 text-sm text-[--color-warning] print:hidden">
          <p className="flex items-center gap-2 font-semibold"><AlertTriangle size={15} /> Selection notes</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-6 text-xs">
            {meta.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
          <p className="mt-2 text-xs opacity-80">
            Add approved questions manually to fill any gaps, or approve more questions in the bank.
          </p>
        </div>
      )}

      <GlassPanel strong className="p-6 sm:p-8 print-sheet">
        {/* Paper heading */}
        <div className="border-b border-[--color-border] pb-5 text-center">
          <h2 className="font-display text-xl font-bold">{paper.title}</h2>
          <p className="mt-1 text-sm text-[--color-text-dim]">
            {[meta.subject, meta.classLevel, meta.board].filter(Boolean).join(' · ')}
          </p>
          <p className="mt-1 text-xs text-[--color-text-faint]">
            Maximum marks: {paper.totalMarks}
            {meta.durationMinutes ? ` · Time allowed: ${meta.durationMinutes} minutes` : ''}
          </p>
          {meta.instructions && (
            <p className="mx-auto mt-3 max-w-2xl whitespace-pre-line text-left text-sm text-[--color-text-dim]">
              {meta.instructions}
            </p>
          )}
        </div>

        {paper.sections.map((section) => (
          <section key={section.id} className="mt-6 print-section">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-[--color-border] pb-2">
              <h3 className="font-display text-base font-semibold">{section.title}</h3>
              <span className="text-xs text-[--color-text-faint]">
                {section.questions.reduce((n, item) => n + item.marks, 0)} marks
              </span>
            </div>
            {section.instructions && <p className="mb-3 text-xs italic text-[--color-text-dim]">{section.instructions}</p>}

            {section.questions.length === 0 && (
              <p className="rounded-lg border border-dashed border-[--color-border] px-4 py-6 text-center text-sm text-[--color-text-dim]">
                No questions in this section.{editable ? ' Use “Add questions” above.' : ''}
              </p>
            )}

            <ol className="flex flex-col gap-4">
              {section.questions.map((item) => {
                questionNumber += 1
                const q = item.question
                return (
                  <li key={item.id} className="group flex items-start gap-3 print-question">
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-white/[0.04] text-xs font-semibold text-[--color-text-dim] print-qnum">
                      {questionNumber}
                    </span>
                    <div className="min-w-0 flex-1">
                      {q ? (
                        <>
                          <p className="whitespace-pre-line text-sm leading-relaxed">{q.text}</p>
                          {q.type === 'mcq' && q.options && (
                            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                              {q.options.map((opt, i) => (
                                <p key={i} className="text-sm text-[--color-text-dim]">
                                  <span className="mr-1.5 font-semibold text-[--color-text-faint]">{OPTION_LETTERS[i] ?? i + 1}.</span>
                                  {opt}
                                </p>
                              ))}
                            </div>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.7rem] text-[--color-text-faint] print:hidden">
                            <span>{QUESTION_TYPE_LABEL[q.type] ?? q.type}</span>
                            <span>· {DIFFICULTY_LABEL[q.difficulty ?? ''] ?? '—'}</span>
                            {q.sourceRef && <span className="truncate">· Source: {q.sourceRef}</span>}
                            {teacher && q.status !== 'approved' && <Badge tone="danger">not approved</Badge>}
                          </div>

                          {teacher && showAnswers && (
                            <div className="mt-2 rounded-lg border border-[--color-success]/20 bg-[--color-success]/5 px-3 py-2 text-xs print-answer">
                              <p><span className="font-semibold text-[--color-success]">Answer:</span> {q.answer ?? '—'}</p>
                              {q.explanation && <p className="mt-1 text-[--color-text-dim]">{q.explanation}</p>}
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-sm text-[--color-warning]">
                          {teacher ? 'This question was deleted from the question bank.' : 'This question is unavailable.'}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {editable && q ? (
                        <>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            defaultValue={item.marksOverride ?? ''}
                            placeholder={String(item.marks)}
                            aria-label={`Marks for question ${questionNumber}`}
                            title="Override marks; clear to use the question's original marks"
                            onBlur={(e) => {
                              const raw = e.target.value.trim()
                              const next = raw === '' ? null : Number(raw)
                              if (next !== null && (!Number.isInteger(next) || next < 1 || next > 100)) {
                                setError('Marks must be a whole number between 1 and 100.')
                                return
                              }
                              if (next !== item.marksOverride) void saveMarks(item, next)
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                            }}
                            className="w-14 rounded-lg border border-[--color-border] bg-transparent px-2 py-1 text-right text-xs text-[--color-text-dim] outline-none focus:border-[--color-accent]/50 print:hidden"
                          />
                          <span className="hidden text-xs text-[--color-text-dim] print:inline">
                            {item.marks}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-[--color-text-dim]">{item.marks}</span>
                      )}
                      <span className="text-[0.7rem] text-[--color-text-faint]">mark{item.marks === 1 ? '' : 's'}</span>
                      {editable && (
                        <button
                          onClick={() => void removeItem(item)}
                          aria-label={`Remove question ${questionNumber}`}
                          className="rounded p-1 text-[--color-text-faint] opacity-0 transition hover:bg-[--color-danger]/10 hover:text-[--color-danger] focus:opacity-100 group-hover:opacity-100 print:hidden"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          </section>
        ))}

        {paper.questionCount === 0 && (
          <p className="mt-8 text-center text-sm text-[--color-text-dim]">This paper has no questions yet.</p>
        )}

        <div className="mt-8 border-t border-[--color-border] pt-4 text-center text-xs text-[--color-text-faint]">
          <FileText size={12} className="mr-1 inline" /> End of paper · {paper.totalMarks} marks
        </div>
      </GlassPanel>

      {teacher && (
        <div className="mt-4 flex justify-end print:hidden">
          <Button variant="danger" loading={busy} onClick={() => void removePaper()}>
            <Trash2 size={15} /> Delete paper
          </Button>
        </div>
      )}

      {addOpen && editable && (
        <AddQuestionModal
          paper={paper}
          onClose={() => setAddOpen(false)}
          onAdded={setPaper}
        />
      )}

      {shareOpen && teacher && (
        <SharePaperModal
          paperId={paper.id}
          paperTitle={paper.title}
          onClose={() => setShareOpen(false)}
          onChanged={(count) =>
            setPaper((prev) => (prev ? { ...prev, sharedCount: count } : prev))
          }
        />
      )}
    </>
  )
}
