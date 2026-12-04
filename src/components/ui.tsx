import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'

/** Shared, composable UI primitives built on the design-system CSS. */

export function GlassPanel({
  children,
  className = '',
  strong = false,
}: {
  children: ReactNode
  className?: string
  strong?: boolean
}) {
  return <div className={`${strong ? 'glass-strong' : 'glass'} ${className}`}>{children}</div>
}

type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'danger'

export function Button({
  variant = 'primary',
  className = '',
  loading = false,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  loading?: boolean
}) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition select-none disabled:opacity-50 disabled:cursor-not-allowed'
  const styles: Record<ButtonVariant, string> = {
    primary: 'btn-primary',
    ghost: 'text-[--color-text-dim] hover:text-[--color-text] hover:bg-white/5',
    outline: 'border border-[--color-border] text-[--color-text] hover:border-[--color-border-bright] hover:bg-white/5',
    danger: 'bg-[--color-danger]/10 text-[--color-danger] border border-[--color-danger]/25 hover:bg-[--color-danger]/20',
  }
  return (
    <button className={`${base} ${styles[variant]} ${className}`} disabled={loading || rest.disabled} {...rest}>
      {loading && <Spinner className="size-4" />}
      {children}
    </button>
  )
}

export function Spinner({ className = 'size-5' }: { className?: string }) {
  return (
    <svg className={`animate-spin text-current ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[0.8rem] font-medium text-[--color-text-dim]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-[--color-text-faint]">{hint}</span>}
    </label>
  )
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`input ${className}`} {...props} />
}

export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`input ${className}`} {...props} />
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  children: ReactNode
}) {
  const tones = {
    neutral: 'bg-white/5 text-[--color-text-dim] border-white/10',
    accent: 'bg-[--color-accent]/10 text-[--color-accent] border-[--color-accent]/25',
    success: 'bg-[--color-success]/10 text-[--color-success] border-[--color-success]/25',
    warning: 'bg-[--color-warning]/10 text-[--color-warning] border-[--color-warning]/25',
    danger: 'bg-[--color-danger]/10 text-[--color-danger] border-[--color-danger]/25',
  }
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl2 border border-dashed border-[--color-border] px-6 py-10 text-center">
      {icon && <div className="text-[--color-text-faint]">{icon}</div>}
      <div>
        <p className="font-semibold text-[--color-text]">{title}</p>
        <p className="mt-1 max-w-md text-sm text-[--color-text-dim]">{description}</p>
      </div>
      {action}
    </div>
  )
}

export function ErrorText({ children }: { children?: ReactNode }) {
  if (!children) return null
  return (
    <p role="alert" className="rounded-lg border border-[--color-danger]/25 bg-[--color-danger]/10 px-3 py-2 text-sm text-[--color-danger]">
      {children}
    </p>
  )
}
