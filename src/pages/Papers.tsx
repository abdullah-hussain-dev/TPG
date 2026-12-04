import { useCallback, useEffect, useState } from 'react'
import { FilePlus2, Files, Clock, Trophy, ListChecks, Trash2, ChevronRight, UserRound, Share2 } from 'lucide-react'
import { api, type PaperSummary } from '../lib/api.ts'
import { useAuth } from '../stores/auth.ts'
import { navigate } from '../lib/router.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, EmptyState, ErrorText, GlassPanel, Spinner } from '../components/ui.tsx'

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  } catch {
    return iso
  }
}

export function Papers() {
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  const [papers, setPapers] = useState<PaperSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)

  const load = useCallback(() => {
    setError(null)
    api
      .get<{ papers: PaperSummary[] }>('/papers')
      .then((res) => setPapers(res.papers))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load papers'))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function remove(id: number) {
    if (!window.confirm('Delete this paper? The questions stay in your question bank.')) return
    setDeleting(id)
    try {
      await api.del(`/papers/${id}`)
      setPapers((prev) => (prev ? prev.filter((p) => p.id !== id) : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setDeleting(null)
    }
  }

  if (user?.role !== 'teacher') {
    return (
      <>
        <PageHeader title="My Papers" subtitle="Papers shared with you" />
        <ErrorText>{error}</ErrorText>
        {!papers && !error && <div className="flex justify-center py-12"><Spinner /></div>}
        {papers && papers.length === 0 && (
          <EmptyState
            icon={<Files size={26} />}
            title="No shared papers yet"
            description="Papers your teacher shares with you will appear here. You will be able to read them without editing."
          />
        )}
        <div className="flex flex-col gap-3">
          {papers?.map((p) => (
            <GlassPanel key={p.id} className="animate-fade-up p-5">
              <button onClick={() => navigate(`/papers/${p.id}`)} className="flex w-full items-center justify-between gap-4 text-left">
                <div className="min-w-0">
                  <p className="truncate font-display text-lg font-semibold">{p.title}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[--color-text-dim]">
                    <span className="inline-flex items-center gap-1"><UserRound size={12} /> {p.ownerName}</span>
                    {p.subject && <span>{p.subject}</span>}
                    {p.classLevel && <span>{p.classLevel}</span>}
                    <span className="inline-flex items-center gap-1"><Trophy size={12} /> {p.totalMarks} marks</span>
                    <span className="inline-flex items-center gap-1"><ListChecks size={12} /> {p.questionCount} questions</span>
                  </p>
                </div>
                <ChevronRight size={18} className="shrink-0 text-[--color-text-faint]" />
              </button>
            </GlassPanel>
          ))}
        </div>
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="My Papers"
        subtitle={
          papers === null
            ? 'Loading…'
            : `${papers.length} paper${papers.length === 1 ? '' : 's'} · ${papers.filter((p) => p.status === 'final').length} final`
        }
        actions={
          <Button onClick={() => navigate('/generate')}>
            <FilePlus2 size={16} /> New paper
          </Button>
        }
      />

      <ErrorText>{error}</ErrorText>

      {!papers && !error && <div className="flex justify-center py-12"><Spinner /></div>}

      {papers && papers.length === 0 && (
        <EmptyState
          icon={<Files size={28} />}
          title="No papers yet"
          description="Build a blueprint and TPG will fill it with approved questions from your bank. You can then adjust questions and marks before finalizing."
          action={
            <Button onClick={() => navigate('/generate')}>
              <FilePlus2 size={16} /> Generate your first paper
            </Button>
          }
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {papers?.map((p) => (
          <GlassPanel key={p.id} className="animate-fade-up group relative p-5 transition hover:border-[--color-accent]/35">
            <button
              onClick={() => navigate(`/papers/${p.id}`)}
              className="block w-full text-left"
              aria-label={`Open ${p.title}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-display text-lg font-semibold group-hover:text-[--color-accent]">{p.title}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[--color-text-dim]">
                    {p.subject && <span>{p.subject}</span>}
                    {p.classLevel && <span>· {p.classLevel}</span>}
                    {p.board && <span>· {p.board}</span>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <Badge tone={p.status === 'final' ? 'success' : 'warning'}>{p.status}</Badge>
                  {typeof p.shareCount === 'number' && p.shareCount > 0 && (
                    <Badge tone="accent">
                      <Share2 size={10} /> {p.shareCount}
                    </Badge>
                  )}
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg border border-[--color-border] px-2.5 py-2">
                  <dt className="flex items-center gap-1 text-[--color-text-faint]"><Trophy size={11} /> Marks</dt>
                  <dd className="mt-0.5 text-sm font-semibold">{p.totalMarks}</dd>
                </div>
                <div className="rounded-lg border border-[--color-border] px-2.5 py-2">
                  <dt className="flex items-center gap-1 text-[--color-text-faint]"><ListChecks size={11} /> Questions</dt>
                  <dd className="mt-0.5 text-sm font-semibold">{p.questionCount}</dd>
                </div>
                <div className="rounded-lg border border-[--color-border] px-2.5 py-2">
                  <dt className="flex items-center gap-1 text-[--color-text-faint]"><Clock size={11} /> Duration</dt>
                  <dd className="mt-0.5 text-sm font-semibold">{p.durationMinutes ? `${p.durationMinutes} min` : '—'}</dd>
                </div>
              </dl>

              <p className="mt-3 text-[0.7rem] text-[--color-text-faint]">Updated {formatDate(p.updatedAt)}</p>
            </button>

            <button
              onClick={() => void remove(p.id)}
              disabled={deleting === p.id}
              aria-label={`Delete ${p.title}`}
              className="absolute bottom-4 right-4 rounded-lg p-2 text-[--color-text-faint] opacity-0 transition hover:bg-[--color-danger]/10 hover:text-[--color-danger] focus:opacity-100 group-hover:opacity-100 disabled:opacity-40"
            >
              <Trash2 size={15} />
            </button>
          </GlassPanel>
        ))}
      </div>
    </>
  )
}
