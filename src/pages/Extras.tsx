import { useState } from 'react'
import { Construction, LogOut, Mail, School, ShieldCheck } from 'lucide-react'
import { useAuth } from '../stores/auth.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, GlassPanel } from '../components/ui.tsx'

const ROADMAP: Record<string, string> = {
  '/questions': 'Stage 3 — searchable question bank with review and approval workflow.',
  '/textbooks': 'Stage 3 — PDF / DOCX / TXT import with chapter and topic organization.',
  '/ai': 'Stage 4 — provider configuration (Groq, OpenRouter, local models) and keys.',
}

/** Stand-in page for modules that arrive in later stages. Clearly labeled; no fake content. */
export function Placeholder({ path }: { path: string }) {
  const what = ROADMAP[path] ?? 'A later stage.'
  return (
    <>
      <PageHeader
        title={path.replace(/^\//, '').replace(/^\w/, (c) => c.toUpperCase())}
        subtitle="Not built yet"
      />
      <GlassPanel className="flex flex-col items-center gap-3 px-8 py-14 text-center">
        <div className="grid size-12 place-items-center rounded-2xl bg-[--color-accent]/10 text-[--color-accent]">
          <Construction size={22} />
        </div>
        <p className="font-semibold">This module ships in an upcoming stage</p>
        <p className="max-w-md text-sm text-[--color-text-dim]">{what}</p>
      </GlassPanel>
    </>
  )
}

/** Real account page: live profile data from the session + functional logout. */
export function AccountSettings() {
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  const logout = useAuth((s) => s.logout)
  const [busy, setBusy] = useState(false)
  if (!user) return null

  return (
    <>
      <PageHeader title="Account Settings" subtitle="Your TPG profile" />
      <div className="grid gap-6 lg:grid-cols-2">
        <GlassPanel className="animate-fade-up p-6">
          <h2 className="mb-5 font-display text-lg font-semibold">Profile</h2>
          <dl className="flex flex-col gap-4 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="flex items-center gap-2 text-[--color-text-dim]"><ShieldCheck size={15} /> Role</dt>
              <dd><Badge tone={user.role === 'teacher' ? 'accent' : 'neutral'}>{user.role}</Badge></dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="flex items-center gap-2 text-[--color-text-dim]"><Mail size={15} /> Email</dt>
              <dd className="truncate font-medium">{user.email}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="flex items-center gap-2 text-[--color-text-dim]"><School size={15} /> Institution</dt>
              <dd className="truncate font-medium">{user.institution ?? '—'}</dd>
            </div>
          </dl>
          <p className="mt-5 text-xs text-[--color-text-faint]">
            Profile editing is not available yet.
          </p>
        </GlassPanel>

        <GlassPanel className="animate-fade-up flex flex-col p-6">
          <h2 className="mb-3 font-display text-lg font-semibold">Session</h2>
          <p className="text-sm text-[--color-text-dim]">
            Signing out clears your session cookie on this device. Your data stays safely in the local database.
          </p>
          <div className="flex-1" />
          <Button
            variant="danger"
            loading={busy}
            className="mt-5 self-start"
            onClick={async () => {
              setBusy(true)
              await logout()
              window.location.hash = '#/'
              window.location.reload()
            }}
          >
            <LogOut size={15} /> Sign out
          </Button>
        </GlassPanel>
      </div>
    </>
  )
}
