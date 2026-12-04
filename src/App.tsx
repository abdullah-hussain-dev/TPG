import { useEffect } from 'react'
import { useAuth } from './stores/auth.ts'
import { useRoute } from './lib/router.ts'
import { AppShell } from './components/layout/AppShell.tsx'
import { Spinner } from './components/ui.tsx'
import { LoginPage } from './pages/Login.tsx'
import { Onboarding } from './pages/Onboarding.tsx'
import { Dashboard } from './pages/Dashboard.tsx'
import { Textbooks } from './pages/Textbooks.tsx'
import { Questions } from './pages/Questions.tsx'
import { AISettings } from './pages/AISettings.tsx'
import { GeneratePaper } from './pages/GeneratePaper.tsx'
import { Papers } from './pages/Papers.tsx'
import { PaperView } from './pages/PaperView.tsx'
import { AccountSettings, Placeholder } from './pages/Extras.tsx'

function Splash() {
  return (
    <div className="grid min-h-screen place-items-center">
      <Spinner className="size-8 text-[--color-accent]" />
    </div>
  )
}

function Page() {
  const route = useRoute()
  if (route.startsWith('/papers/')) return <PaperView />
  switch (route) {
    case '/':
      return <Dashboard />
    case '/textbooks':
      return <Textbooks />
    case '/questions':
      return <Questions />
    case '/ai':
      return <AISettings />
    case '/generate':
      return <GeneratePaper />
    case '/papers':
      return <Papers />
    case '/account':
      return <AccountSettings />
    default:
      return <Placeholder path={route} />
  }
}

export default function App() {
  const auth = useAuth()

  useEffect(() => {
    void auth.bootstrap()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (auth.phase === 'loading') return <Splash />
  if (auth.phase === 'setup') return <Onboarding />
  if (auth.phase === 'guest') return <LoginPage />

  return (
    <AppShell>
      <Page />
    </AppShell>
  )
}
