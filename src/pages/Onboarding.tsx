import { useState, type FormEvent } from 'react'
import { GraduationCap, Check, ArrowRight } from 'lucide-react'
import { useAuth } from '../stores/auth.ts'
import { api, ApiError } from '../lib/api.ts'
import { Button, ErrorText, Field, GlassPanel, Input } from '../components/ui.tsx'

const STEPS = ['Welcome', 'Create account', 'Institution', 'Done'] as const

const BOARDS = [
  'PCTB (Punjab Curriculum & Textbook Board)',
  'Federal Board (FDE/FBISE)',
  'Sindh Board (STBB)',
  'KPK Board (KPTBB)',
  'Balochistan Board (BTBB)',
  'Cambridge / O-A Levels',
  'Other',
]

const CLASSES = ['Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10', 'Class 11', 'Class 12']

/**
 * First-run experience. Step 1 is informational; steps 2–3 create the first
 * teacher account and store institution preferences via the real API.
 */
export function Onboarding() {
  const register = useAuth((s) => s.register)
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [institution, setInstitution] = useState('')
  const [board, setBoard] = useState(BOARDS[0])
  const [defaultClass, setDefaultClass] = useState(CLASSES[3])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function finish() {
    setError(null)
    setBusy(true)
    try {
      await register({ name: name.trim(), email: email.trim(), password, institution: institution.trim() || undefined })
      // Store preferences; non-fatal if it fails (can be set later in Account Settings).
      try {
        await api.post('/settings', {
          institution: institution.trim() || name.trim(),
          default_board: board,
          default_class: defaultClass,
          onboarding_complete: '1',
        })
      } catch {
        /* preferences can be completed later */
      }
      setStep(3)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Account creation failed. Please try again.')
      setBusy(false)
      return
    }
    setBusy(false)
  }

  return (
    <div className="grid min-h-screen place-items-center px-6">
      <div className="w-full max-w-lg animate-fade-up">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-gradient-to-br from-[#5b6bff] to-[#a855f7] shadow-[0_8px_30px_rgba(99,102,241,0.4)]">
            <GraduationCap size={26} className="text-white" />
          </div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-gradient">Welcome to TPG</h1>
        </div>

        {/* Progress */}
        <div className="mb-6 flex items-center gap-2 px-2">
          {STEPS.map((label, i) => (
            <div key={label} className="flex flex-1 items-center gap-2">
              <div
                className={`grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold transition ${
                  i < step
                    ? 'border-[--color-success]/40 bg-[--color-success]/15 text-[--color-success]'
                    : i === step
                      ? 'border-[--color-accent]/50 bg-[--color-accent]/15 text-[--color-accent]'
                      : 'border-[--color-border] text-[--color-text-faint]'
                }`}
              >
                {i < step ? <Check size={12} /> : i + 1}
              </div>
              <span className={`hidden text-xs sm:block ${i === step ? 'text-[--color-text]' : 'text-[--color-text-faint]'}`}>
                {label}
              </span>
              {i < STEPS.length - 1 && <div className="h-px flex-1 bg-[--color-border]" />}
            </div>
          ))}
        </div>

        <GlassPanel strong className="p-8">
          {step === 0 && (
            <div className="flex flex-col gap-5">
              <p className="text-sm leading-relaxed text-[--color-text-dim]">
                TPG helps you build examination papers from your textbooks, question bank, and AI
                assistance — with automatic marks validation and professional export to PDF and DOCX.
              </p>
              <ul className="flex flex-col gap-2.5 text-sm">
                {[
                  'Import textbooks and organize them by chapter and topic',
                  'Build a searchable question bank you fully control',
                  'Generate blueprint-validated papers with exact mark totals',
                  'AI assistance is optional — TPG works fully without it',
                ].map((t) => (
                  <li key={t} className="flex items-start gap-2.5">
                    <Check size={16} className="mt-0.5 shrink-0 text-[--color-success]" />
                    <span className="text-[--color-text]">{t}</span>
                  </li>
                ))}
              </ul>
              <Button onClick={() => setStep(1)} className="w-full">
                Get started <ArrowRight size={16} />
              </Button>
            </div>
          )}

          {step === 1 && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                setStep(2)
              }}
            >
              <p className="text-sm text-[--color-text-dim]">
                The first account you create is the <strong className="text-[--color-text]">teacher (owner)</strong> account.
              </p>
              <Field label="Your name">
                <Input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ayesha Khan" />
              </Field>
              <Field label="Email">
                <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@school.edu.pk" />
              </Field>
              <Field label="Password" hint="At least 8 characters. Stored hashed (scrypt) — never in plain text.">
                <Input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Button type="submit" className="w-full">
                Continue <ArrowRight size={16} />
              </Button>
            </form>
          )}

          {step === 2 && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                void finish()
              }}
            >
              <Field label="Institution / school name (optional)">
                <Input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="e.g. Govt. High School, Lahore" />
              </Field>
              <Field label="Education board" hint="Used as the default when generating papers. You can change it any time.">
                <select className="input" value={board} onChange={(e) => setBoard(e.target.value)}>
                  {BOARDS.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </Field>
              <Field label="Default class">
                <select className="input" value={defaultClass} onChange={(e) => setDefaultClass(e.target.value)}>
                  {CLASSES.map((cl) => (
                    <option key={cl} value={cl}>{cl}</option>
                  ))}
                </select>
              </Field>
              <ErrorText>{error}</ErrorText>
              <Button type="submit" loading={busy} className="w-full">
                Create account
              </Button>
            </form>
          )}

          {step === 3 && (
            <div className="flex flex-col items-center gap-4 py-4 text-center">
              <div className="grid size-12 place-items-center rounded-full border border-[--color-success]/30 bg-[--color-success]/15 text-[--color-success]">
                <Check size={22} />
              </div>
              <div>
                <p className="font-semibold">You're all set, {name.split(' ')[0]}</p>
                <p className="mt-1 text-sm text-[--color-text-dim]">
                  Your workspace is ready. Start by importing a textbook or exploring the dashboard.
                </p>
              </div>
              <Button onClick={() => window.location.reload()} className="w-full">
                Open dashboard
              </Button>
            </div>
          )}
        </GlassPanel>
      </div>
    </div>
  )
}
