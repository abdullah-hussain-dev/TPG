import type { ReactNode } from 'react'
import {
  LayoutDashboard,
  FilePlus2,
  BookOpenCheck,
  LibraryBig,
  Files,
  Sparkles,
  Settings,
  GraduationCap,
} from 'lucide-react'
import { useRoute, navigate } from '../../lib/router.ts'
import { useAuth } from '../../stores/auth.ts'
import { Badge } from '../ui.tsx'

interface NavItem {
  path: string
  label: string
  icon: ReactNode
}

const NAV: NavItem[] = [
  { path: '/', label: 'Dashboard', icon: <LayoutDashboard size={18} /> },
  { path: '/generate', label: 'Generate Paper', icon: <FilePlus2 size={18} /> },
  { path: '/questions', label: 'Question Bank', icon: <BookOpenCheck size={18} /> },
  { path: '/textbooks', label: 'Textbooks', icon: <LibraryBig size={18} /> },
  { path: '/papers', label: 'My Papers', icon: <Files size={18} /> },
  { path: '/ai', label: 'AI Settings', icon: <Sparkles size={18} /> },
  { path: '/account', label: 'Account Settings', icon: <Settings size={18} /> },
]

export function AppShell({ children }: { children: ReactNode }) {
  const route = useRoute()
  const user = useAuth((s) => (s.phase === 'authed' ? s.user : null))
  if (!user) return null

  const visibleNav = NAV.filter((item) =>
    user.role === 'teacher'
      ? true
      : ['/', '/papers', '/account'].includes(item.path),
  )

  return (
    <div className="flex min-h-screen print:block">
      {/* Sidebar */}
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-white/[0.06] bg-[rgba(10,14,26,0.6)] p-5 backdrop-blur-xl print:hidden">
        <button
          onClick={() => navigate('/')}
          className="mb-8 flex items-center gap-3 text-left"
          aria-label="TPG home"
        >
          <div className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-[#5b6bff] to-[#a855f7] shadow-[0_4px_18px_rgba(99,102,241,0.4)]">
            <GraduationCap size={20} className="text-white" />
          </div>
          <div>
            <p className="font-display text-lg font-bold tracking-tight text-gradient">TPG</p>
            <p className="text-[0.7rem] text-[--color-text-faint]">Test Paper Generator</p>
          </div>
        </button>

        <nav className="flex flex-1 flex-col gap-1" aria-label="Main">
          {visibleNav.map((item) => {
            const active = route === item.path || (item.path !== '/' && route.startsWith(item.path))
            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-[--color-accent]/12 text-white shadow-[inset_0_0_0_1px_rgba(109,124,255,0.25),0_0_18px_rgba(109,124,255,0.12)]'
                    : 'text-[--color-text-dim] hover:bg-white/5 hover:text-[--color-text]'
                }`}
              >
                <span className={active ? 'text-[--color-accent]' : ''}>{item.icon}</span>
                {item.label}
              </button>
            )
          })}
        </nav>

        <div className="glass px-3 py-3">
          <p className="truncate text-sm font-semibold">{user.name}</p>
          <div className="mt-1.5 flex items-center gap-2">
            <Badge tone={user.role === 'teacher' ? 'accent' : 'neutral'}>{user.role}</Badge>
          </div>
        </div>
      </aside>

      {/* Main */}
      <main className="min-w-0 flex-1 print:block">
        <div className="mx-auto max-w-6xl px-8 py-10 print:max-w-none print:p-0">{children}</div>
      </main>
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions,
  className = '',
}: {
  title: string
  subtitle?: string
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={`mb-8 flex flex-wrap items-end justify-between gap-4 ${className}`}>
      <div className="animate-fade-up">
        <h1 className="font-display text-2xl font-bold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[--color-text-dim]">{subtitle}</p>}
      </div>
      {actions && <div className="animate-fade-up flex items-center gap-2">{actions}</div>}
    </div>
  )
}
