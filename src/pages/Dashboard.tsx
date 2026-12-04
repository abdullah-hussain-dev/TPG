import { useEffect, useState } from 'react'
import { FileText, BookOpenCheck, LibraryBig, Sparkles, CircleCheck, FilePlus2, Upload, ListPlus, Files } from 'lucide-react'
import { api, type AIConfigInfo, type Stats } from '../lib/api.ts'
import { navigate } from '../lib/router.ts'
import { useAuth } from '../stores/auth.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, EmptyState, ErrorText, GlassPanel, Spinner } from '../components/ui.tsx'

function StatCard({
  icon,
  label,
  value,
  to,
}: {
  icon: React.ReactNode
  label: string
  value: number | null
  to: string
}) {
  return (
    <GlassPanel className="animate-fade-up cursor-pointer p-5 transition hover:border-white/15 hover:shadow-[0_0_24px_rgba(109,124,255,0.08)]" >
      <button className="flex w-full items-center gap-4 text-left" onClick={() => navigate(to)}>
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-[--color-accent]/10 text-[--color-accent]">
          {icon}
        </div>
        <div>
          <p className="text-2xl font-bold tabular-nums">
            {value === null ? <Spinner className="size-5" /> : value}
          </p>
          <p className="text-sm text-[--color-text-dim]">{label}</p>
        </div>
      </button>
    </GlassPanel>
  )
}

export function Dashboard() {
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  const [stats, setStats] = useState<Stats | null>(null)
  const [aiConfig, setAiConfig] = useState<AIConfigInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .get<Stats>('/stats')
      .then((s) => {
        if (!cancelled) setStats(s)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load stats')
      })
    if (user?.role === 'teacher') {
      api
        .get<{ config: AIConfigInfo }>('/ai/config')
        .then((res) => {
          if (!cancelled) setAiConfig(res.config)
        })
        .catch(() => {
          if (!cancelled) setAiConfig(null)
        })
    }
    return () => {
      cancelled = true
    }
  }, [user?.role])

  const firstName = user?.name.split(' ')[0] ?? 'there'

  return (
    <>
      <PageHeader
        title={`Welcome back, ${firstName}`}
        subtitle={user?.institution ? user.institution : 'Your examination paper workspace'}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {user?.role === 'teacher' ? (
          <>
            <StatCard icon={<Files size={20} />} label="Papers" value={stats?.counts.papers ?? null} to="/papers" />
            <StatCard icon={<BookOpenCheck size={20} />} label="Questions in bank" value={stats?.counts.questions ?? null} to="/questions" />
            <StatCard icon={<LibraryBig size={20} />} label="Textbooks" value={stats?.counts.books ?? null} to="/textbooks" />
          </>
        ) : (
          <StatCard icon={<Files size={20} />} label="Shared papers" value={stats?.counts.papers ?? null} to="/papers" />
        )}
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-3">
        {user?.role === 'teacher' ? (
          <>
            {/* Quick actions */}
            <GlassPanel className="animate-fade-up p-6 lg:col-span-2">
              <h2 className="mb-4 font-display text-lg font-semibold">Quick actions</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[
                  { icon: <FilePlus2 size={18} />, label: 'Generate paper', desc: 'Blueprint → paper → export', to: '/generate' },
                  { icon: <Upload size={18} />, label: 'Import textbook', desc: 'PDF, DOCX or TXT', to: '/textbooks' },
                  { icon: <ListPlus size={18} />, label: 'Add questions', desc: 'Manually or via AI', to: '/questions' },
                ].map((a) => (
                  <button
                    key={a.label}
                    onClick={() => navigate(a.to)}
                    className="group rounded-xl2 border border-[--color-border] p-4 text-left transition hover:border-[--color-accent]/40 hover:shadow-[0_0_20px_rgba(109,124,255,0.1)]"
                  >
                    <div className="mb-3 grid size-9 place-items-center rounded-lg bg-[--color-accent]/10 text-[--color-accent] transition group-hover:scale-105">
                      {a.icon}
                    </div>
                    <p className="text-sm font-semibold">{a.label}</p>
                    <p className="mt-0.5 text-xs text-[--color-text-faint]">{a.desc}</p>
                  </button>
                ))}
              </div>
            </GlassPanel>

            {/* AI status — real state only */}
            <GlassPanel className="animate-fade-up p-6">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
                  <Sparkles size={18} className="text-[--color-accent-2]" /> AI engine
                </h2>
                {aiConfig?.configured ? <Badge tone="success">configured</Badge> : <Badge tone="warning">not configured</Badge>}
              </div>
              <p className="text-sm leading-relaxed text-[--color-text-dim]">
                {aiConfig?.configured
                  ? `${aiConfig.providerId} · ${aiConfig.modelId}${aiConfig.hasKey ? '' : ' · no key required'}. Generated questions are always drafts until you review them.`
                  : 'AI question generation is not set up yet. TPG\'s rule-based generator and question bank work without AI — configure a provider when you\'re ready.'}
              </p>
              <Button variant="outline" className="mt-4 w-full" onClick={() => navigate('/ai')}>
                {aiConfig?.configured ? 'Manage AI settings' : 'Configure AI'}
              </Button>
            </GlassPanel>
          </>
        ) : (
          <GlassPanel className="animate-fade-up p-6 lg:col-span-3">
            <h2 className="mb-2 font-display text-lg font-semibold">Student workspace</h2>
            <p className="text-sm text-[--color-text-dim]">
              Papers your teachers share with you appear in <strong className="text-[--color-text]">My Papers</strong>.
              Shared papers are read-only and do not expose the answer key.
            </p>
            <Button variant="outline" className="mt-4" onClick={() => navigate('/papers')}>
              Open My Papers
            </Button>
          </GlassPanel>
        )}
      </div>

      {/* Recent papers — real data, real empty state */}
      <div className="mt-8">
        <h2 className="mb-4 font-display text-lg font-semibold">Recent papers</h2>
        <ErrorText>{error}</ErrorText>
        {stats && stats.recentPapers.length === 0 && (
          <EmptyState
            icon={<FileText size={28} />}
            title={user?.role === 'student' ? 'No shared papers yet' : 'No papers yet'}
            description={
              user?.role === 'student'
                ? 'Papers your teacher shares with you will appear here.'
                : 'Your generated papers will appear here. Create your first paper to get started.'
            }
            action={
              user?.role === 'teacher' ? (
                <Button onClick={() => navigate('/generate')}>Generate your first paper</Button>
              ) : undefined
            }
          />
        )}
        {stats && stats.recentPapers.length > 0 && (
          <GlassPanel className="divide-y divide-white/5 overflow-hidden">
            {stats.recentPapers.map((p) => (
              <button
                key={p.id}
                onClick={() => navigate(`/papers/${p.id}`)}
                className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left transition hover:bg-white/[0.03]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <FileText size={16} className="shrink-0 text-[--color-text-faint]" />
                  <span className="truncate text-sm font-medium">{p.title}</span>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs text-[--color-text-faint]">
                  {p.totalMarks !== null && <span className="tabular-nums">{p.totalMarks} marks</span>}
                  {p.status === 'final' ? (
                    <Badge tone="success"><CircleCheck size={11} /> final</Badge>
                  ) : (
                    <Badge>draft</Badge>
                  )}
                </div>
              </button>
            ))}
          </GlassPanel>
        )}
      </div>
    </>
  )
}
