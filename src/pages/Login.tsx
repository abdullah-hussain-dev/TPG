import { useState, type FormEvent } from 'react'
import { GraduationCap } from 'lucide-react'
import { useAuth } from '../stores/auth.ts'
import { ApiError } from '../lib/api.ts'
import { Button, ErrorText, Field, GlassPanel, Input } from '../components/ui.tsx'

export function LoginPage() {
  const login = useAuth((s) => s.login)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await login(email.trim(), password)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign in failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-screen place-items-center px-6">
      <div className="w-full max-w-sm animate-fade-up">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-gradient-to-br from-[#5b6bff] to-[#a855f7] shadow-[0_8px_30px_rgba(99,102,241,0.4)]">
            <GraduationCap size={26} className="text-white" />
          </div>
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-gradient">TPG</h1>
            <p className="mt-1 text-sm text-[--color-text-dim]">Sign in to your workspace</p>
          </div>
        </div>

        <GlassPanel strong className="p-7">
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Field label="Email">
              <Input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="teacher@school.edu.pk"
              />
            </Field>
            <Field label="Password">
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
            </Field>
            <ErrorText>{error}</ErrorText>
            <Button type="submit" loading={busy} className="mt-1 w-full">
              Sign in
            </Button>
          </form>
        </GlassPanel>
      </div>
    </div>
  )
}
