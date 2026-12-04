import { useEffect, useMemo, useState } from 'react'
import { Check, Search, Share2, UserRound, X } from 'lucide-react'
import { api, type PaperShare, type StudentOption } from '../lib/api.ts'
import { Badge, Button, ErrorText, GlassPanel, Input, Spinner } from './ui.tsx'

/** Owner-only dialog for granting/revoking student access to one paper. */
export function SharePaperModal({
  paperId,
  paperTitle,
  onClose,
  onChanged,
}: {
  paperId: number
  paperTitle: string
  onClose: () => void
  onChanged: (count: number) => void
}) {
  const [students, setStudents] = useState<StudentOption[] | null>(null)
  const [shares, setShares] = useState<PaperShare[] | null>(null)
  const [search, setSearch] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      api.get<{ students: StudentOption[] }>('/students'),
      api.get<{ shares: PaperShare[] }>(`/papers/${paperId}/shares`),
    ])
      .then(([studentRes, shareRes]) => {
        if (cancelled) return
        setStudents(studentRes.students)
        setShares(shareRes.shares)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load sharing details')
      })
    return () => {
      cancelled = true
    }
  }, [paperId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const sharedIds = useMemo(() => new Set((shares ?? []).map((s) => s.studentId)), [shares])

  const filtered = useMemo(() => {
    if (!students) return null
    const needle = search.trim().toLowerCase()
    if (!needle) return students
    return students.filter(
      (s) =>
        s.name.toLowerCase().includes(needle) ||
        s.email.toLowerCase().includes(needle) ||
        (s.institution ?? '').toLowerCase().includes(needle),
    )
  }, [students, search])

  async function toggle(student: StudentOption) {
    setError(null)
    setNotice(null)
    setBusyId(student.id)
    try {
      const wasShared = sharedIds.has(student.id)
      const res = wasShared
        ? await api.del<{ shares: PaperShare[] }>(`/papers/${paperId}/shares/${student.id}`)
        : await api.post<{ shares: PaperShare[] }>(`/papers/${paperId}/shares`, {
            studentId: student.id,
          })
      setShares(res.shares)
      onChanged(res.shares.length)
      setNotice(
        wasShared ? `Removed ${student.name}'s access.` : `Shared with ${student.name}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update sharing')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <GlassPanel strong className="flex max-h-[90vh] w-full max-w-2xl animate-fade-up flex-col p-6">
        <div className="flex min-h-0 flex-col" onClick={(e) => e.stopPropagation()}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
                <Share2 size={18} className="text-[--color-accent]" /> Share paper
              </h2>
              <p className="mt-0.5 text-sm text-[--color-text-dim]">
                {paperTitle} · {shares ? `${shares.length} student${shares.length === 1 ? '' : 's'}` : 'Loading…'}
              </p>
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-[--color-text-faint] hover:bg-white/5 hover:text-[--color-text]"
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </div>

          <div className="relative mb-3">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[--color-text-faint]"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search students by name, email, or institution…"
              className="pl-9"
            />
          </div>

          <p className="mb-3 rounded-lg border border-[--color-border] bg-white/[0.02] px-3 py-2 text-xs text-[--color-text-dim]">
            Shared papers are read-only for students and never include the answer key. Students
            create accounts from the sign-in screen and then appear in this list.
          </p>

          {notice && (
            <p className="mb-3 flex items-center gap-1.5 rounded-lg border border-[--color-success]/25 bg-[--color-success]/10 px-3 py-2 text-xs text-[--color-success]">
              <Check size={13} /> {notice}
            </p>
          )}
          <ErrorText>{error}</ErrorText>

          <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl border border-[--color-border]">
            {!filtered && !error && (
              <div className="flex justify-center py-10">
                <Spinner />
              </div>
            )}
            {filtered && filtered.length === 0 && (
              <div className="px-4 py-10 text-center text-sm text-[--color-text-dim]">
                {students && students.length === 0 ? (
                  <>
                    <UserRound size={24} className="mx-auto mb-2 text-[--color-text-faint]" />
                    No student accounts yet. A student can sign up from the login screen; their
                    account will appear here.
                  </>
                ) : (
                  'No students match your search.'
                )}
              </div>
            )}
            {filtered?.map((student) => {
              const shared = sharedIds.has(student.id)
              return (
                <div
                  key={student.id}
                  className="flex items-center gap-3 border-b border-[--color-border] px-4 py-3 last:border-b-0"
                >
                  <div className="grid size-9 shrink-0 place-items-center rounded-full bg-[--color-accent]/15 text-sm font-semibold text-[--color-accent]">
                    {student.name.trim().charAt(0).toUpperCase() || '?'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{student.name}</p>
                    <p className="truncate text-xs text-[--color-text-dim]">
                      {student.email}
                      {student.institution ? ` · ${student.institution}` : ''}
                    </p>
                  </div>
                  {shared && <Badge tone="success">Shared</Badge>}
                  <Button
                    variant={shared ? 'outline' : 'primary'}
                    className="shrink-0 px-3 py-1.5"
                    loading={busyId === student.id}
                    disabled={busyId !== null && busyId !== student.id}
                    onClick={() => void toggle(student)}
                  >
                    {shared ? 'Remove' : 'Share'}
                  </Button>
                </div>
              )
            })}
          </div>

          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      </GlassPanel>
    </div>
  )
}
